"use client";

import { useCallback, useEffect, useState } from "react";
import { PhoneCall, RefreshCw } from "lucide-react";
import { PageHeader } from "@/components/dashboard/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from "@/components/ui/sheet";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";

type Sentiment = "positive" | "neutral" | "negative";

interface TranscriptTurn {
  role?: string;
  content?: string;
  speaker?: string;
  text?: string;
}

interface ConversationRow {
  id: string;
  call_sid: string | null;
  sentiment: Sentiment | null;
  intent: string | null;
  lead_score: number;
  duration_seconds: number | null;
  created_at: string;
  transcript: TranscriptTurn[];
  agents?: { name: string } | null;
}

const SENTIMENT_VARIANT: Record<Sentiment, "default" | "secondary" | "destructive"> = {
  positive: "default",
  neutral: "secondary",
  negative: "destructive",
};

function formatDuration(secs: number | null) {
  if (secs == null) return "—";
  return `${Math.floor(secs / 60)}m ${String(secs % 60).padStart(2, "0")}s`;
}

function formatDate(iso: string) {
  const d = new Date(iso);
  return d.toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function formatIntent(intent: string | null) {
  if (!intent) return "General";
  return intent.replaceAll("_", " ");
}

function normalizeTurn(turn: TranscriptTurn): { isAgent: boolean; text: string } {
  const isAgent =
    turn.role === "assistant" ||
    turn.role === "agent" ||
    turn.speaker === "agent" ||
    turn.speaker === "assistant";
  const text = (turn.content ?? turn.text ?? "").trim();
  return { isAgent, text };
}

export default function ConversationsPage() {
  const [conversations, setConversations] = useState<ConversationRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [selected, setSelected] = useState<ConversationRow | null>(null);

  const load = useCallback(async (silent = false) => {
    if (!silent) setRefreshing(true);
    try {
      const res = await fetch("/api/conversations", { cache: "no-store" });
      const data = await res.json();
      setConversations(Array.isArray(data) ? data : []);
    } catch {
      // Keep existing state on transient error
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void load();
    const onFocus = () => void load(true);
    window.addEventListener("focus", onFocus);
    const poller = setInterval(() => {
      if (document.visibilityState === "visible") void load(true);
    }, 15_000);
    return () => {
      window.removeEventListener("focus", onFocus);
      clearInterval(poller);
    };
  }, [load]);

  return (
    <div>
      <PageHeader
        title="Conversations"
        description="Every voice call your clinic receptionists have handled, with full transcripts and outcomes."
        action={
          <Button
            variant="outline"
            size="sm"
            onClick={() => void load()}
            disabled={refreshing}
            className="rounded-full"
          >
            <RefreshCw className={`size-3.5 ${refreshing ? "animate-spin" : ""}`} />
            Refresh
          </Button>
        }
      />

      <div className="overflow-hidden rounded-2xl border border-brand-border bg-brand-surface">
        <Table>
          <TableHeader>
            <TableRow className="border-brand-border hover:bg-transparent">
              <TableHead className="text-brand-muted">Call / Agent</TableHead>
              <TableHead className="text-brand-muted">Outcome</TableHead>
              <TableHead className="text-brand-muted">Duration</TableHead>
              <TableHead className="text-brand-muted">Sentiment</TableHead>
              <TableHead className="text-brand-muted">Lead score</TableHead>
              <TableHead className="text-brand-muted">Date</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {loading ? (
              Array.from({ length: 4 }).map((_, i) => (
                <TableRow key={i} className="border-brand-border">
                  <TableCell><Skeleton className="h-4 w-36" /></TableCell>
                  <TableCell><Skeleton className="h-4 w-24" /></TableCell>
                  <TableCell><Skeleton className="h-4 w-16" /></TableCell>
                  <TableCell><Skeleton className="h-4 w-20" /></TableCell>
                  <TableCell><Skeleton className="h-4 w-10" /></TableCell>
                  <TableCell><Skeleton className="h-4 w-28" /></TableCell>
                </TableRow>
              ))
            ) : conversations.length === 0 ? (
              <TableRow>
                <TableCell colSpan={6} className="py-12 text-center text-brand-muted">
                  <PhoneCall className="mx-auto mb-3 size-6 text-brand-teal" />
                  <p className="font-medium text-brand-text">No voice conversations recorded yet</p>
                  <p className="mt-1 text-xs text-brand-muted">
                    Start a call from your Agents page or clinic booking link — completed calls and transcripts will appear here automatically.
                  </p>
                </TableCell>
              </TableRow>
            ) : (
              conversations.map((c) => (
                <TableRow
                  key={c.id}
                  onClick={() => setSelected(c)}
                  className="cursor-pointer border-brand-border hover:bg-brand-surface-raised"
                >
                  <TableCell>
                    <p className="font-medium text-brand-text">
                      {c.agents?.name || "AI Receptionist"}
                    </p>
                    <p className="font-data text-[11px] text-brand-muted">
                      {c.call_sid ?? c.id.slice(0, 8)}
                    </p>
                  </TableCell>
                  <TableCell className="capitalize text-xs text-brand-text">
                    {formatIntent(c.intent)}
                  </TableCell>
                  <TableCell className="font-data text-xs text-brand-muted">
                    {formatDuration(c.duration_seconds)}
                  </TableCell>
                  <TableCell>
                    <Badge variant={SENTIMENT_VARIANT[c.sentiment as Sentiment] ?? "secondary"}>
                      {c.sentiment ?? "neutral"}
                    </Badge>
                  </TableCell>
                  <TableCell className="font-data text-xs text-brand-text">
                    {c.lead_score ?? 0}
                  </TableCell>
                  <TableCell className="text-xs text-brand-muted">
                    {formatDate(c.created_at)}
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>

      <Sheet open={!!selected} onOpenChange={(o) => !o && setSelected(null)}>
        <SheetContent className="border-brand-border bg-brand-surface sm:max-w-lg">
          {selected && (
            <>
              <SheetHeader>
                <SheetTitle className="font-display text-brand-text">
                  {selected.agents?.name || "Voice Call"}
                </SheetTitle>
                <SheetDescription>
                  {formatDate(selected.created_at)} ·{" "}
                  {formatDuration(selected.duration_seconds)} ·{" "}
                  <span className="capitalize">{formatIntent(selected.intent)}</span> · Lead score:{" "}
                  {selected.lead_score ?? 0}
                </SheetDescription>
              </SheetHeader>
              <Separator className="bg-brand-border" />
              <div className="flex flex-col gap-3 overflow-y-auto px-4 pb-6 pt-2">
                {!selected.transcript || selected.transcript.length === 0 ? (
                  <p className="py-6 text-center text-sm text-brand-muted">
                    No transcript lines were captured for this call.
                  </p>
                ) : (
                  selected.transcript.map((rawTurn, i) => {
                    const turn = normalizeTurn(rawTurn);
                    if (!turn.text) return null;
                    return (
                      <div
                        key={i}
                        dir="auto"
                        className={
                          turn.isAgent
                            ? "max-w-[85%] self-start rounded-2xl rounded-tl-sm border border-brand-border/70 bg-[#E6EFE2]/70 px-3.5 py-2.5 text-sm text-brand-text"
                            : "max-w-[85%] self-end rounded-2xl rounded-tr-sm border border-brand-border bg-brand-surface-raised px-3.5 py-2.5 text-sm text-brand-text"
                        }
                      >
                        <p className="mb-1 font-data text-[10px] uppercase tracking-wide text-brand-muted">
                          {turn.isAgent ? selected.agents?.name || "Receptionist" : "Caller"}
                        </p>
                        <p className="whitespace-pre-wrap leading-relaxed">{turn.text}</p>
                      </div>
                    );
                  })
                )}
              </div>
            </>
          )}
        </SheetContent>
      </Sheet>
    </div>
  );
}
