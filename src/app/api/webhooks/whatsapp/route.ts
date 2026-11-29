import { NextResponse } from 'next/server'
import { createHmac } from 'crypto'

import { supabaseAdmin } from '@/lib/supabase/admin'
import { z } from 'zod'
import { safeEqual } from '@/lib/security'

/**
 * Meta (WhatsApp Cloud API) webhook.
 *
 * GET  — subscription handshake (hub.verify_token check).
 * POST — incoming messages, verified against X-Hub-Signature-256
 *        using META_APP_SECRET, then forwarded to the n8n workflow.
 */

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url)
  const mode = searchParams.get('hub.mode')
  const token = searchParams.get('hub.verify_token')
  const challenge = searchParams.get('hub.challenge')
  const expected = process.env.META_VERIFY_TOKEN

  if (mode === 'subscribe' && token && expected && safeEqual(token, expected)) {
    return new Response(challenge, { status: 200 })
  }
  return new Response('Forbidden', { status: 403 })
}

export async function POST(request: Request) {
  const rawBody = await request.text()

  // Verify the payload actually came from Meta.
  const appSecret = process.env.META_APP_SECRET
  if (appSecret) {
    const signature = request.headers.get('x-hub-signature-256') ?? ''
    const expected =
      'sha256=' + createHmac('sha256', appSecret).update(rawBody, 'utf8').digest('hex')
    if (!signature || !safeEqual(signature, expected)) {
      return new Response('Invalid signature', { status: 401 })
    }
  } else {
    return new Response('WhatsApp webhook is not configured', { status: 503 })
  }

  let body: unknown
  try {
    body = JSON.parse(rawBody)
  } catch {
    return new Response('Invalid JSON', { status: 400 })
  }

  const payload = z.object({
    entry: z.array(
      z.object({
        changes: z.array(
          z.object({
            value: z.object({
              statuses: z
                .array(
                  z.object({
                    id: z.string(),
                    status: z.string(),
                    errors: z
                      .array(
                        z.object({
                          code: z.number().optional(),
                          title: z.string().optional(),
                          message: z.string().optional(),
                        })
                      )
                      .optional(),
                  })
                )
                .optional(),
            }),
          })
        ),
      })
    ),
  }).safeParse(body)
  if (payload.success) {
    for (const entry of payload.data.entry) for (const change of entry.changes) for (const event of change.value.statuses ?? []) {
      const predecessors: Record<string, string[]> = {
        sent: ['queued', 'sending', 'accepted'],
        delivered: ['queued', 'sending', 'accepted', 'sent'],
        read: ['queued', 'sending', 'accepted', 'sent', 'delivered'],
        failed: ['queued', 'sending', 'accepted', 'sent'],
      }
      if (!predecessors[event.status]) continue
      const firstErr = event.errors?.[0]
      const failureDetail =
        event.status === 'failed'
          ? firstErr?.title || firstErr?.message
            ? `WhatsApp delivery failed${firstErr.code ? ` (code ${firstErr.code})` : ''}: ${firstErr.title || firstErr.message}`
            : 'WhatsApp could not deliver the confirmation. Check the recipient and Meta account.'
          : null
      const { error } = await supabaseAdmin.from('appointments').update({
        whatsapp_status: event.status,
        whatsapp_error: failureDetail,
      }).eq('whatsapp_message_id', event.id).in('whatsapp_status', predecessors[event.status])
      if (error) return new Response('Could not record delivery update', { status: 503 })
    }
  }

  const webhookBase = process.env.N8N_WEBHOOK_BASE
  if (webhookBase) {
    try {
      await fetch(`${webhookBase}/whatsapp-message`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(10_000),
      })
    } catch (err) {
      console.error('n8n forward failed:', err)
    }
  }

  // Always 200 so Meta doesn't retry-storm us.
  return NextResponse.json({ status: 'ok' })
}
