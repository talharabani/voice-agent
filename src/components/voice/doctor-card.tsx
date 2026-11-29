'use client';

import { useState } from 'react';
import {
  Award,
  BadgeCheck,
  Clock3,
  Languages,
  Stethoscope,
  ArrowUpRight,
  GraduationCap,
  ChevronDown,
  ChevronUp,
  Banknote,
  Video,
  Building2,
  ShieldCheck,
} from 'lucide-react';
import {
  buildDoctorAvailabilitySummary,
  formatFeeAmount,
  resolveDoctorFee,
} from '@/lib/voice/doctor-fees';
import type { PublicDoctor } from '@/types/database';

export function DoctorCard({
  doctor,
  highlighted = false,
  onAsk,
}: {
  doctor: PublicDoctor;
  highlighted?: boolean;
  onAsk?: (doctor: PublicDoctor) => void;
}) {
  const [brokenPhoto, setBrokenPhoto] = useState(false);
  const [expanded, setExpanded] = useState(false);

  const initials = doctor.name
    .replace(/^dr\.?\s*/i, '')
    .split(' ')
    .filter(Boolean)
    .map((part) => part[0])
    .slice(0, 2)
    .join('')
    .toUpperCase();

  const currency = doctor.fee_currency || 'PKR';
  const resolvedFee = resolveDoctorFee({ doctor });
  const followupFmt = formatFeeAmount(doctor.followup_fee, currency);
  const onlineFmt = formatFeeAmount(doctor.online_consultation_fee, currency);
  const availabilitySummary = buildDoctorAvailabilitySummary(doctor);
  const services = doctor.services_offered ?? [];
  const extraSpecs = doctor.additional_specialties ?? [];
  const supportsInPerson = doctor.supports_in_person ?? true;
  const supportsOnline = doctor.supports_online ?? false;

  const hasExpandableDetails = Boolean(
    doctor.description ||
      doctor.certifications ||
      services.length > 0 ||
      doctor.concern_keywords.length > 0 ||
      doctor.followup_rules ||
      doctor.cancellation_policy ||
      doctor.booking_restrictions
  );

  return (
    <article
      id={`doctor-${doctor.id}`}
      className={`doctor-profile scroll-mt-6 overflow-hidden rounded-2xl border bg-brand-surface-raised text-left transition-all ${
        highlighted
          ? 'border-brand-teal shadow-[0_0_0_3px_#7e9b7628]'
          : 'border-brand-border hover:border-brand-teal/60'
      }`}
    >
      <div className="p-5">
        <div className="flex items-start gap-4">
          <div className="relative shrink-0">
            <div className="flex size-20 items-center justify-center overflow-hidden rounded-full border-2 border-brand-teal/40 bg-brand-teal/15 font-display text-xl font-semibold text-brand-text shadow-xs">
              {doctor.photo_url && !brokenPhoto ? (
                <img
                  src={doctor.photo_url}
                  alt={doctor.name}
                  className="size-full object-cover"
                  loading="lazy"
                  referrerPolicy="no-referrer"
                  onError={() => setBrokenPhoto(true)}
                />
              ) : (
                initials || 'DR'
              )}
            </div>
            <span
              title="Verified Clinic Doctor"
              className="absolute -bottom-0.5 -right-0.5 flex size-6 items-center justify-center rounded-full border-2 border-brand-surface-raised bg-[#1F7A52] text-white"
            >
              <BadgeCheck className="size-3.5" />
            </span>
          </div>

          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="inline-flex items-center gap-1 rounded-full bg-[#1F7A52]/10 px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-[#1F7A52]">
                Verified
              </span>
              {supportsInPerson && (
                <span className="inline-flex items-center gap-1 rounded-full border border-brand-border bg-brand-bg px-2 py-0.5 text-[10px] text-brand-muted">
                  <Building2 className="size-2.5" />
                  In-Person
                </span>
              )}
              {supportsOnline && (
                <span className="inline-flex items-center gap-1 rounded-full border border-[#5B7760]/40 bg-[#E6EFE2] px-2 py-0.5 text-[10px] font-medium text-[#2F4D34]">
                  <Video className="size-2.5" />
                  Online
                </span>
              )}
              {highlighted && (
                <span className="rounded-full bg-brand-teal/20 px-2.5 py-0.5 text-[10px] font-medium text-brand-text">
                  Recommended
                </span>
              )}
            </div>

            <h3 className="mt-1.5 font-display text-lg font-semibold leading-snug text-brand-text">
              {doctor.name}
            </h3>
            {doctor.title && (
              <p className="text-xs font-medium text-[#4A6850]">{doctor.title}</p>
            )}
            <p className="mt-0.5 flex items-center gap-1.5 text-xs font-medium text-brand-muted">
              <Stethoscope className="size-3.5 shrink-0 text-brand-teal" />
              <span>
                {doctor.specialty}
                {extraSpecs.length > 0 ? ` · ${extraSpecs.join(', ')}` : ''}
              </span>
            </p>
            {doctor.qualifications && (
              <p className="mt-1 flex items-center gap-1.5 text-xs text-brand-muted">
                <GraduationCap className="size-3.5 shrink-0" />
                {doctor.qualifications}
              </p>
            )}
          </div>
        </div>

        {/* 3-column summary bar: Fee, Experience, Languages */}
        <div className="mt-4 grid grid-cols-3 divide-x divide-brand-border rounded-xl border border-brand-border bg-brand-bg/60 py-2.5 text-center">
          <div className="px-2">
            <p className="truncate font-display text-sm font-semibold text-brand-text">
              {resolvedFee.configured && resolvedFee.formatted
                ? resolvedFee.formatted
                : 'On request'}
            </p>
            <p className="text-[10px] text-brand-muted">Consultation Fee</p>
          </div>
          <div className="px-2">
            <p className="font-display text-sm font-semibold text-brand-text">
              {doctor.experience_years > 0 ? `${doctor.experience_years} Yrs` : '—'}
            </p>
            <p className="text-[10px] text-brand-muted">Experience</p>
          </div>
          <div className="px-2">
            <p className="truncate font-display text-sm font-semibold text-brand-text">
              {doctor.languages.length ? doctor.languages.slice(0, 2).join(', ') : 'Clinic std'}
            </p>
            <p className="text-[10px] text-brand-muted">Languages</p>
          </div>
        </div>

        {/* Secondary fee strip (Follow-up / Online) when configured */}
        {(followupFmt || onlineFmt) && (
          <div className="mt-2.5 flex flex-wrap items-center gap-2 text-[11px]">
            {followupFmt && (
              <span className="inline-flex items-center gap-1 rounded-lg border border-brand-border bg-brand-surface px-2.5 py-1 font-data text-brand-text">
                <Banknote className="size-3 text-[#5B7760]" />
                Follow-up: {followupFmt}
              </span>
            )}
            {onlineFmt && supportsOnline && (
              <span className="inline-flex items-center gap-1 rounded-lg border border-brand-border bg-brand-surface px-2.5 py-1 font-data text-brand-text">
                <Video className="size-3 text-[#5B7760]" />
                Online: {onlineFmt}
              </span>
            )}
          </div>
        )}

        {/* Timings & Languages */}
        <div className="mt-3.5 space-y-2 text-xs text-brand-muted">
          {availabilitySummary && (
            <p className="flex items-start gap-2 rounded-lg bg-brand-surface px-3 py-2 text-brand-text">
              <Clock3 className="mt-0.5 size-3.5 shrink-0 text-brand-teal" />
              <span>{availabilitySummary}</span>
            </p>
          )}
          {doctor.languages.length > 0 && (
            <p className="flex items-center gap-2 px-1">
              <Languages className="size-3.5 shrink-0" />
              Speaks: {doctor.languages.join(', ')}
            </p>
          )}
        </div>

        {/* Expandable full profile, service fees & booking rules */}
        {hasExpandableDetails && (
          <div className="mt-3">
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              className="flex items-center gap-1 text-xs font-medium text-brand-text hover:underline"
            >
              <Award className="size-3.5 text-brand-teal" />
              {expanded ? 'Hide full profile' : 'View full profile, services & rules'}
              {expanded ? <ChevronUp className="size-3.5" /> : <ChevronDown className="size-3.5" />}
            </button>

            {expanded && (
              <div className="mt-3 space-y-3 border-t border-brand-border pt-3">
                {doctor.description && (
                  <p className="whitespace-pre-line text-xs leading-relaxed text-brand-muted">
                    {doctor.description}
                  </p>
                )}

                {doctor.certifications && (
                  <p className="text-xs text-brand-muted">
                    <span className="font-medium text-brand-text">Certifications: </span>
                    {doctor.certifications}
                  </p>
                )}

                {services.length > 0 && (
                  <div className="space-y-1.5">
                    <p className="font-data text-[10px] font-semibold uppercase tracking-wider text-brand-muted">
                      Services &amp; Pricing
                    </p>
                    <div className="space-y-1">
                      {services.map((svc) => {
                        const feeStr = formatFeeAmount(svc.fee, currency);
                        const fuStr = formatFeeAmount(svc.followup_fee, currency);
                        return (
                          <div
                            key={svc.id}
                            className="flex items-center justify-between gap-2 rounded-lg border border-brand-border/70 bg-brand-bg/70 px-2.5 py-1.5 text-[11px]"
                          >
                            <span className="font-medium text-brand-text">
                              {svc.name}
                              {svc.duration_minutes ? (
                                <span className="ml-1.5 font-data text-[10px] text-brand-muted">
                                  ({svc.duration_minutes}m)
                                </span>
                              ) : null}
                            </span>
                            <span className="shrink-0 font-data text-[#3F5D45]">
                              {feeStr || 'Clinic std'}
                              {fuStr ? ` · FU ${fuStr}` : ''}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {(doctor.followup_rules ||
                  doctor.cancellation_policy ||
                  doctor.booking_restrictions) && (
                  <div className="space-y-1 rounded-lg border border-brand-border/70 bg-brand-bg/50 p-2.5 text-[11px] text-brand-muted">
                    <p className="flex items-center gap-1 font-data text-[10px] font-semibold uppercase tracking-wider text-brand-text">
                      <ShieldCheck className="size-3 text-[#5B7760]" />
                      Booking Rules
                    </p>
                    {doctor.followup_rules && <p>Follow-up: {doctor.followup_rules}</p>}
                    {doctor.cancellation_policy && <p>Cancellation: {doctor.cancellation_policy}</p>}
                    {doctor.booking_restrictions && <p>Notes: {doctor.booking_restrictions}</p>}
                  </div>
                )}

                {doctor.concern_keywords.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {doctor.concern_keywords.slice(0, 12).map((tag) => (
                      <span
                        key={tag}
                        className="rounded-full border border-brand-border bg-brand-bg px-2.5 py-0.5 text-[10px] text-brand-muted"
                      >
                        {tag}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {onAsk && (
        <div className="border-t border-brand-border bg-brand-bg/50 px-5 py-3">
          <button
            type="button"
            onClick={() => onAsk(doctor)}
            className="flex w-full items-center justify-between rounded-xl bg-brand-text px-4 py-2.5 text-xs font-medium text-brand-bg transition-opacity hover:opacity-90"
          >
            <span>Book / Ask about {doctor.name}</span>
            <ArrowUpRight className="size-4" />
          </button>
        </div>
      )}
    </article>
  );
}
