'use client';

import { useEffect, useState } from 'react';
import {
  Banknote,
  CalendarClock,
  GraduationCap,
  Pencil,
  Plus,
  ShieldCheck,
  Stethoscope,
  Trash2,
  Upload,
  UserRound,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import { PageHeader } from '@/components/dashboard/page-header';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { DoctorCard } from '@/components/voice/doctor-card';
import { formatFeeAmount, parseDoctorServices } from '@/lib/voice/doctor-fees';
import type { ClinicService, DoctorRow, DoctorServiceFee } from '@/types/database';

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;
type Weekday = (typeof WEEKDAYS)[number];
const CURRENCIES = ['PKR', 'USD', 'AED', 'GBP', 'SAR', 'EUR'] as const;

type DoctorFormState = {
  // Basic info
  name: string;
  title: string;
  specialty: string;
  additional_specialties: string;
  description: string;
  photo_url: string;
  is_active: boolean;

  // Fees & services
  fee_currency: string;
  initial_consultation_fee: string;
  followup_fee: string;
  online_consultation_fee: string;
  services_offered: DoctorServiceFee[];

  // Availability & modes
  working_days: Weekday[];
  start_time: string;
  end_time: string;
  break_times: string;
  availability: string;
  supports_in_person: boolean;
  supports_online: boolean;

  // Professional info
  qualifications: string;
  certifications: string;
  experience_years: string;
  languages: string;
  concern_keywords: string;

  // Booking rules
  slot_duration_minutes: string;
  max_appointments_per_slot: string;
  followup_rules: string;
  cancellation_policy: string;
  booking_restrictions: string;
};

const emptyForm: DoctorFormState = {
  name: '',
  title: '',
  specialty: '',
  additional_specialties: '',
  description: '',
  photo_url: '',
  is_active: true,
  fee_currency: 'PKR',
  initial_consultation_fee: '',
  followup_fee: '',
  online_consultation_fee: '',
  services_offered: [],
  working_days: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
  start_time: '',
  end_time: '',
  break_times: '',
  availability: '',
  supports_in_person: true,
  supports_online: false,
  qualifications: '',
  certifications: '',
  experience_years: '',
  languages: '',
  concern_keywords: '',
  slot_duration_minutes: '',
  max_appointments_per_slot: '1',
  followup_rules: '',
  cancellation_policy: '',
  booking_restrictions: '',
};

const emptyServiceDraft = {
  name: '',
  fee: '',
  followup_fee: '',
  duration_minutes: '',
  mode: 'both' as 'both' | 'in_person' | 'online',
};

function parseOptionalNumber(raw: string): number | null {
  const trimmed = raw.trim().replace(/,/g, '');
  if (!trimmed) return null;
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num < 0) return null;
  return num;
}

export default function DoctorsPage() {
  const [doctors, setDoctors] = useState<DoctorRow[]>([]);
  const [clinicServices, setClinicServices] = useState<ClinicService[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [form, setForm] = useState<DoctorFormState>(emptyForm);
  const [serviceDraft, setServiceDraft] = useState(emptyServiceDraft);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    Promise.all([
      fetch('/api/doctors', { signal: controller.signal }),
      fetch('/api/clinic', { signal: controller.signal }),
    ])
      .then(async ([docRes, clinicRes]) => {
        const data = await docRes.json();
        if (!docRes.ok) {
          throw new Error(data.error ?? 'Could not load doctors. Please try again or contact support.');
        }
        setDoctors(data.doctors ?? []);

        if (clinicRes.ok) {
          const clinicData = await clinicRes.json().catch(() => ({}));
          if (Array.isArray(clinicData?.clinic?.services)) {
            setClinicServices(clinicData.clinic.services);
          }
        }
      })
      .catch((err) => {
        if (!controller.signal.aborted) setError(err.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, []);

  function edit(doctor?: DoctorRow) {
    setEditing(doctor?.id ?? null);
    setServiceDraft(emptyServiceDraft);
    if (!doctor) {
      setForm(emptyForm);
      setOpen(true);
      return;
    }
    const parsedDays = (doctor.working_days ?? []).filter((d): d is Weekday =>
      (WEEKDAYS as readonly string[]).includes(d)
    );
    setForm({
      name: doctor.name ?? '',
      title: doctor.title ?? '',
      specialty: doctor.specialty ?? '',
      additional_specialties: (doctor.additional_specialties ?? []).join(', '),
      description: doctor.description ?? '',
      photo_url: doctor.photo_url ?? '',
      is_active: doctor.is_active ?? true,
      fee_currency: doctor.fee_currency || 'PKR',
      initial_consultation_fee:
        doctor.initial_consultation_fee != null ? String(doctor.initial_consultation_fee) : '',
      followup_fee: doctor.followup_fee != null ? String(doctor.followup_fee) : '',
      online_consultation_fee:
        doctor.online_consultation_fee != null ? String(doctor.online_consultation_fee) : '',
      services_offered: parseDoctorServices(doctor.services_offered),
      working_days: parsedDays,
      start_time: doctor.start_time ?? '',
      end_time: doctor.end_time ?? '',
      break_times: doctor.break_times ?? '',
      availability: doctor.availability ?? '',
      supports_in_person: doctor.supports_in_person ?? true,
      supports_online: doctor.supports_online ?? false,
      qualifications: doctor.qualifications ?? '',
      certifications: doctor.certifications ?? '',
      experience_years: doctor.experience_years ? String(doctor.experience_years) : '',
      languages: (doctor.languages ?? []).join(', '),
      concern_keywords: (doctor.concern_keywords ?? []).join(', '),
      slot_duration_minutes: doctor.slot_duration_minutes ? String(doctor.slot_duration_minutes) : '',
      max_appointments_per_slot: String(doctor.max_appointments_per_slot ?? 1),
      followup_rules: doctor.followup_rules ?? '',
      cancellation_policy: doctor.cancellation_policy ?? '',
      booking_restrictions: doctor.booking_restrictions ?? '',
    });
    setOpen(true);
  }

  async function removeDoctor(doctor: DoctorRow) {
    if (!window.confirm(`Remove ${doctor.name} from your clinic directory?`)) return;
    const prev = doctors;
    setDoctors((rows) => rows.filter((r) => r.id !== doctor.id));
    try {
      const res = await fetch(`/api/doctors/${doctor.id}`, { method: 'DELETE' });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error ?? 'Could not remove doctor');
      }
      toast.success(`${doctor.name} removed`);
    } catch (err) {
      setDoctors(prev);
      toast.error(err instanceof Error ? err.message : 'Could not remove doctor');
    }
  }

  function handlePhotoUpload(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      toast.error('Please select an image file (JPG, PNG, or WebP).');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const size = 320;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        const minSide = Math.min(img.width, img.height);
        const sx = (img.width - minSide) / 2;
        const sy = (img.height - minSide) / 2;
        ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, size, size);
        const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
        setForm((p) => ({ ...p, photo_url: dataUrl }));
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  }

  function toggleWorkingDay(day: Weekday) {
    setForm((prev) => ({
      ...prev,
      working_days: prev.working_days.includes(day)
        ? prev.working_days.filter((d) => d !== day)
        : WEEKDAYS.filter((w) => w === day || prev.working_days.includes(w)),
    }));
  }

  function addDoctorService() {
    const trimmed = serviceDraft.name.trim();
    if (trimmed.length < 2) {
      toast.error('Enter a service or procedure name (at least 2 characters).');
      return;
    }
    const fee = parseOptionalNumber(serviceDraft.fee);
    if (serviceDraft.fee.trim() && fee === null) {
      toast.error('Enter a valid non-negative service fee.');
      return;
    }
    const followupFee = parseOptionalNumber(serviceDraft.followup_fee);
    if (serviceDraft.followup_fee.trim() && followupFee === null) {
      toast.error('Enter a valid non-negative follow-up fee.');
      return;
    }
    const dur = serviceDraft.duration_minutes.trim() ? Number(serviceDraft.duration_minutes) : null;
    if (dur !== null && (!Number.isInteger(dur) || dur < 5 || dur > 180)) {
      toast.error('Service duration must be between 5 and 180 minutes.');
      return;
    }
    const id =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `doc-svc-${Date.now()}`;
    const item: DoctorServiceFee = {
      id,
      name: trimmed,
      fee,
      followup_fee: followupFee,
      duration_minutes: dur,
      mode: serviceDraft.mode,
    };
    setForm((prev) => ({ ...prev, services_offered: [...prev.services_offered, item] }));
    setServiceDraft(emptyServiceDraft);
  }

  function removeDoctorService(id: string) {
    setForm((prev) => ({
      ...prev,
      services_offered: prev.services_offered.filter((s) => s.id !== id),
    }));
  }

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (!form.supports_in_person && !form.supports_online) {
      toast.error('Enable at least one consultation mode (In-person or Online).');
      return;
    }
    const initialFee = parseOptionalNumber(form.initial_consultation_fee);
    if (form.initial_consultation_fee.trim() && initialFee === null) {
      toast.error('Initial consultation fee must be a valid non-negative number.');
      return;
    }
    const followupFee = parseOptionalNumber(form.followup_fee);
    if (form.followup_fee.trim() && followupFee === null) {
      toast.error('Follow-up fee must be a valid non-negative number.');
      return;
    }
    const onlineFee = parseOptionalNumber(form.online_consultation_fee);
    if (form.online_consultation_fee.trim() && onlineFee === null) {
      toast.error('Online consultation fee must be a valid non-negative number.');
      return;
    }

    setSaving(true);
    try {
      const slotMins = form.slot_duration_minutes.trim() ? Number(form.slot_duration_minutes) : null;
      const expYears = form.experience_years.trim() ? Math.max(0, Math.min(80, Math.trunc(Number(form.experience_years) || 0))) : 0;
      const maxPerSlot = Math.max(1, Math.min(20, Math.trunc(Number(form.max_appointments_per_slot) || 1)));

      const payload = {
        name: form.name.trim(),
        title: form.title.trim(),
        specialty: form.specialty.trim(),
        additional_specialties: form.additional_specialties
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
        qualifications: form.qualifications.trim(),
        certifications: form.certifications.trim(),
        experience_years: expYears,
        description: form.description.trim(),
        photo_url: form.photo_url.trim() || null,
        fee_currency: form.fee_currency.trim().toUpperCase() || 'PKR',
        initial_consultation_fee: initialFee,
        followup_fee: followupFee,
        online_consultation_fee: onlineFee,
        services_offered: form.services_offered,
        consultation_fee:
          initialFee != null ? formatFeeAmount(initialFee, form.fee_currency) ?? '' : '',
        working_days: form.working_days,
        start_time: form.start_time.trim(),
        end_time: form.end_time.trim(),
        break_times: form.break_times.trim(),
        availability: form.availability.trim(),
        supports_in_person: form.supports_in_person,
        supports_online: form.supports_online,
        slot_duration_minutes: slotMins,
        max_appointments_per_slot: maxPerSlot,
        followup_rules: form.followup_rules.trim(),
        cancellation_policy: form.cancellation_policy.trim(),
        booking_restrictions: form.booking_restrictions.trim(),
        languages: form.languages
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
        concern_keywords: form.concern_keywords
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
        is_active: form.is_active,
      };

      const res = await fetch(editing ? `/api/doctors/${editing}` : '/api/doctors', {
        method: editing ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? 'Could not save doctor');
      setDoctors((rows) =>
        editing ? rows.map((row) => (row.id === editing ? data.doctor : row)) : [...rows, data.doctor]
      );
      setOpen(false);
      setError('');
      if (data.warning) {
        toast.warning(data.warning);
      } else {
        toast.success('Doctor profile & fees saved — AI receptionist updated immediately');
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not save doctor');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div>
      <PageHeader
        title="Your medical team"
        description="Configure complete doctor profiles, clinic-defined consultation fees, availability, and booking rules for your AI receptionist."
        action={
          <Button onClick={() => edit()}>
            <Plus className="size-4" />
            Add doctor
          </Button>
        }
      />

      <div className="mb-6 rounded-2xl border border-brand-border bg-brand-teal/10 p-5 text-sm leading-relaxed text-brand-muted">
        <Stethoscope className="mb-2 size-5 text-brand-text" />
        Only information configured here is shared by your AI voice agent. Fees are never assumed or
        hardcoded—if you leave a fee blank, the agent politely offers to have clinic staff confirm it.
      </div>

      {error && (
        <p role="alert" className="mb-5 text-sm text-red-700">
          {error}
        </p>
      )}

      {loading ? (
        <p className="py-12 text-brand-muted">Loading your team...</p>
      ) : doctors.length ? (
        <div className="grid items-start gap-5 md:grid-cols-2 xl:grid-cols-3">
          {doctors.map((doctor) => (
            <div key={doctor.id} className="space-y-2">
              <DoctorCard doctor={doctor} />
              <div className="flex items-center justify-between px-1 text-xs">
                <span className="text-brand-muted">
                  {doctor.is_active ? 'Visible to patients' : 'Hidden from patients'}
                </span>
                <div className="flex items-center gap-1">
                  <Button variant="ghost" size="sm" onClick={() => edit(doctor)}>
                    <Pencil className="size-3.5" />
                    Edit
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="text-brand-muted hover:text-destructive"
                    onClick={() => void removeDoctor(doctor)}
                    aria-label={`Remove ${doctor.name}`}
                  >
                    <Trash2 className="size-3.5" />
                  </Button>
                </div>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="rounded-2xl border border-dashed border-brand-border p-12 text-center">
          <Stethoscope className="mx-auto mb-4 size-8 text-brand-teal" />
          <h2 className="font-display text-xl">Introduce your doctors</h2>
          <p className="mx-auto mt-2 max-w-sm text-sm text-brand-muted">
            Add your doctors, consultation fees, services, and working hours so the AI receptionist
            can answer caller questions accurately.
          </p>
          <Button className="mt-5" onClick={() => edit()}>
            Add your first doctor
          </Button>
        </div>
      )}

      <Dialog
        open={open}
        onOpenChange={(value) => {
          if (!saving) setOpen(value);
        }}
      >
        <DialogContent
          showCloseButton={!saving}
          className="max-h-[92dvh] overflow-y-auto border-brand-border bg-brand-surface text-brand-text sm:max-w-3xl"
        >
          <DialogTitle className="font-display text-xl">
            {editing ? 'Edit doctor profile & fees' : 'Add a doctor'}
          </DialogTitle>
          <DialogDescription>
            Only <strong>Full Name</strong> and <strong>Primary Specialization</strong> are required.
            All other fields are optional and automatically power your AI voice agent.
          </DialogDescription>

          <form onSubmit={save} className="mt-2 space-y-6">
            {/* SECTION 1: BASIC INFORMATION */}
            <section className="space-y-4 rounded-2xl border border-brand-border bg-brand-bg/50 p-4">
              <div className="flex items-center justify-between">
                <h3 className="flex items-center gap-2 font-display text-sm font-semibold text-brand-text">
                  <UserRound className="size-4 text-[#5B7760]" />
                  1. Basic Information
                </h3>
                <span className="font-data text-[10px] uppercase tracking-wider text-brand-muted">
                  * Required
                </span>
              </div>

              <div className="flex items-center gap-4 rounded-xl border border-brand-border bg-brand-surface p-3">
                <div className="flex size-16 shrink-0 items-center justify-center overflow-hidden rounded-full border border-brand-border bg-brand-teal/20 font-display text-lg">
                  {form.photo_url ? (
                    <img
                      src={form.photo_url}
                      alt="Doctor preview"
                      className="size-full object-cover"
                    />
                  ) : (
                    'DR'
                  )}
                </div>
                <div className="min-w-0 flex-1 space-y-1.5">
                  <p className="text-xs font-medium">Profile photo (Optional)</p>
                  <div className="flex flex-wrap items-center gap-2">
                    <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-brand-border bg-brand-bg px-3 py-1.5 text-xs font-medium hover:bg-brand-teal/15">
                      <Upload className="size-3.5" />
                      Upload photo
                      <input
                        type="file"
                        accept="image/*"
                        className="hidden"
                        onChange={handlePhotoUpload}
                      />
                    </label>
                    {form.photo_url && (
                      <button
                        type="button"
                        onClick={() => setForm((p) => ({ ...p, photo_url: '' }))}
                        className="inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-xs text-brand-muted hover:text-brand-text"
                      >
                        <X className="size-3.5" />
                        Remove
                      </button>
                    )}
                  </div>
                </div>
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="doctor-name">
                    Doctor full name <span className="text-red-700">*</span>
                  </Label>
                  <Input
                    id="doctor-name"
                    required
                    maxLength={120}
                    placeholder="Dr. Ahmed Raza"
                    value={form.name}
                    onChange={(e) => setForm((p) => ({ ...p, name: e.target.value }))}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="doctor-title">Professional title (Optional)</Label>
                  <Input
                    id="doctor-title"
                    maxLength={120}
                    placeholder="Consultant Dermatologist / Senior Surgeon"
                    value={form.title}
                    onChange={(e) => setForm((p) => ({ ...p, title: e.target.value }))}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="doctor-specialty">
                    Primary medical specialization <span className="text-red-700">*</span>
                  </Label>
                  <Input
                    id="doctor-specialty"
                    required
                    maxLength={160}
                    placeholder="Dermatology"
                    value={form.specialty}
                    onChange={(e) => setForm((p) => ({ ...p, specialty: e.target.value }))}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="doctor-extra-spec">
                    Additional specialties (Optional, comma separated)
                  </Label>
                  <Input
                    id="doctor-extra-spec"
                    maxLength={300}
                    placeholder="Aesthetic Medicine, Hair Restoration"
                    value={form.additional_specialties}
                    onChange={(e) =>
                      setForm((p) => ({ ...p, additional_specialties: e.target.value }))
                    }
                  />
                </div>
                <div className="space-y-1.5 sm:col-span-2">
                  <Label htmlFor="doctor-photo-url">Or Profile Photo HTTPS URL (Optional)</Label>
                  <Input
                    id="doctor-photo-url"
                    maxLength={250000}
                    placeholder="https://..."
                    value={form.photo_url}
                    onChange={(e) => setForm((p) => ({ ...p, photo_url: e.target.value }))}
                  />
                </div>
                <div className="space-y-1.5 sm:col-span-2">
                  <Label htmlFor="doctor-description">Short professional introduction (Optional)</Label>
                  <Textarea
                    id="doctor-description"
                    rows={3}
                    maxLength={2000}
                    placeholder="Clinical focus, treatments handled, and relevant professional background."
                    value={form.description}
                    onChange={(e) => setForm((p) => ({ ...p, description: e.target.value }))}
                  />
                </div>
                <label className="flex items-center gap-2.5 text-sm sm:col-span-2">
                  <input
                    type="checkbox"
                    className="size-4 accent-[#5B7760]"
                    checked={form.is_active}
                    onChange={(e) => setForm((p) => ({ ...p, is_active: e.target.checked }))}
                  />
                  Active &amp; visible to callers / booking agent
                </label>
              </div>
            </section>

            {/* SECTION 2: CONSULTATION FEES & SERVICES */}
            <section className="space-y-4 rounded-2xl border border-brand-border bg-brand-bg/50 p-4">
              <div className="flex items-center justify-between">
                <h3 className="flex items-center gap-2 font-display text-sm font-semibold text-brand-text">
                  <Banknote className="size-4 text-[#5B7760]" />
                  2. Consultation Fees &amp; Services
                </h3>
                <span className="font-data text-[10px] uppercase tracking-wider text-brand-muted">
                  Optional · Default PKR
                </span>
              </div>

              <div className="grid gap-4 sm:grid-cols-4">
                <div className="space-y-1.5">
                  <Label htmlFor="doctor-currency">Currency</Label>
                  <select
                    id="doctor-currency"
                    value={form.fee_currency}
                    onChange={(e) => setForm((p) => ({ ...p, fee_currency: e.target.value }))}
                    className="h-9 w-full rounded-md border border-brand-border bg-brand-surface px-3 text-sm text-brand-text"
                  >
                    {CURRENCIES.map((cur) => (
                      <option key={cur} value={cur}>
                        {cur}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="doctor-initial-fee">Initial consultation fee</Label>
                  <Input
                    id="doctor-initial-fee"
                    type="number"
                    min={0}
                    step="any"
                    placeholder="2500"
                    value={form.initial_consultation_fee}
                    onChange={(e) =>
                      setForm((p) => ({ ...p, initial_consultation_fee: e.target.value }))
                    }
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="doctor-followup-fee">Follow-up fee</Label>
                  <Input
                    id="doctor-followup-fee"
                    type="number"
                    min={0}
                    step="any"
                    placeholder="1500"
                    value={form.followup_fee}
                    onChange={(e) => setForm((p) => ({ ...p, followup_fee: e.target.value }))}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="doctor-online-fee">Online fee (if different)</Label>
                  <Input
                    id="doctor-online-fee"
                    type="number"
                    min={0}
                    step="any"
                    placeholder="2000"
                    value={form.online_consultation_fee}
                    onChange={(e) =>
                      setForm((p) => ({ ...p, online_consultation_fee: e.target.value }))
                    }
                  />
                </div>
              </div>

              {/* Per-service fees list */}
              <div className="space-y-3 rounded-xl border border-brand-border bg-brand-surface p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-xs font-semibold text-brand-text">
                      Services &amp; Service-Specific Fees (Optional)
                    </p>
                    <p className="text-[11px] text-brand-muted">
                      Define specific procedures/treatments this doctor offers (e.g. PRP Consultation,
                      Dental Whitening) with custom fees or durations.
                    </p>
                  </div>
                </div>

                {form.services_offered.length > 0 && (
                  <div className="space-y-2">
                    {form.services_offered.map((svc) => (
                      <div
                        key={svc.id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-brand-border bg-brand-bg/70 px-3 py-2 text-xs"
                      >
                        <div>
                          <span className="font-medium text-brand-text">{svc.name}</span>
                          <span className="ml-2 font-data text-[11px] text-[#3F5D45]">
                            {svc.fee != null
                              ? formatFeeAmount(svc.fee, form.fee_currency)
                              : 'Uses doctor default fee'}
                            {svc.followup_fee != null
                              ? ` · Follow-up: ${formatFeeAmount(svc.followup_fee, form.fee_currency)}`
                              : ''}
                          </span>
                          <span className="ml-2 font-data text-[10px] text-brand-muted">
                            {svc.duration_minutes ? `${svc.duration_minutes} min` : 'Default duration'} ·{' '}
                            {svc.mode === 'in_person'
                              ? 'In-person'
                              : svc.mode === 'online'
                                ? 'Online'
                                : 'In-person & Online'}
                          </span>
                        </div>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="size-7 text-brand-muted hover:text-destructive"
                          onClick={() => removeDoctorService(svc.id)}
                          aria-label={`Remove ${svc.name}`}
                        >
                          <Trash2 className="size-3.5" />
                        </Button>
                      </div>
                    ))}
                  </div>
                )}

                {clinicServices.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[11px] text-brand-muted">Quick fill from clinic:</span>
                    {clinicServices.slice(0, 8).map((cs) => (
                      <button
                        key={cs.id}
                        type="button"
                        onClick={() =>
                          setServiceDraft((p) => ({
                            ...p,
                            name: cs.name,
                            duration_minutes: cs.duration_minutes ? String(cs.duration_minutes) : p.duration_minutes,
                          }))
                        }
                        className="rounded-full border border-brand-border bg-brand-bg px-2.5 py-0.5 text-[11px] text-brand-text hover:border-[#5B7760]"
                      >
                        + {cs.name}
                      </button>
                    ))}
                  </div>
                )}

                <div className="grid gap-2.5 sm:grid-cols-5">
                  <Input
                    className="sm:col-span-2"
                    placeholder="Service / procedure (e.g. PRP Consultation)"
                    value={serviceDraft.name}
                    onChange={(e) => setServiceDraft((p) => ({ ...p, name: e.target.value }))}
                  />
                  <Input
                    type="number"
                    min={0}
                    step="any"
                    placeholder={`Fee (${form.fee_currency})`}
                    value={serviceDraft.fee}
                    onChange={(e) => setServiceDraft((p) => ({ ...p, fee: e.target.value }))}
                  />
                  <Input
                    type="number"
                    min={0}
                    step="any"
                    placeholder="Follow-up fee"
                    value={serviceDraft.followup_fee}
                    onChange={(e) =>
                      setServiceDraft((p) => ({ ...p, followup_fee: e.target.value }))
                    }
                  />
                  <Input
                    type="number"
                    min={5}
                    max={180}
                    placeholder="Mins (e.g. 30)"
                    value={serviceDraft.duration_minutes}
                    onChange={(e) =>
                      setServiceDraft((p) => ({ ...p, duration_minutes: e.target.value }))
                    }
                  />
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <select
                    aria-label="Service consultation mode"
                    value={serviceDraft.mode}
                    onChange={(e) =>
                      setServiceDraft((p) => ({
                        ...p,
                        mode: e.target.value as 'both' | 'in_person' | 'online',
                      }))
                    }
                    className="h-8 rounded-md border border-brand-border bg-brand-bg px-2.5 text-xs text-brand-text"
                  >
                    <option value="both">In-person &amp; Online</option>
                    <option value="in_person">In-person only</option>
                    <option value="online">Online only</option>
                  </select>
                  <Button type="button" variant="outline" size="sm" onClick={addDoctorService}>
                    <Plus className="size-3.5" />
                    Add service fee
                  </Button>
                </div>
              </div>
            </section>

            {/* SECTION 3: AVAILABILITY & CONSULTATION MODES */}
            <section className="space-y-4 rounded-2xl border border-brand-border bg-brand-bg/50 p-4">
              <div className="flex items-center justify-between">
                <h3 className="flex items-center gap-2 font-display text-sm font-semibold text-brand-text">
                  <CalendarClock className="size-4 text-[#5B7760]" />
                  3. Availability &amp; Consultation Modes
                </h3>
                <span className="font-data text-[10px] uppercase tracking-wider text-brand-muted">
                  Optional
                </span>
              </div>

              <div className="flex flex-wrap gap-5 text-xs">
                <label className="flex items-center gap-2 font-medium text-brand-text">
                  <input
                    type="checkbox"
                    className="size-4 accent-[#5B7760]"
                    checked={form.supports_in_person}
                    onChange={(e) =>
                      setForm((p) => ({ ...p, supports_in_person: e.target.checked }))
                    }
                  />
                  In-person consultations available
                </label>
                <label className="flex items-center gap-2 font-medium text-brand-text">
                  <input
                    type="checkbox"
                    className="size-4 accent-[#5B7760]"
                    checked={form.supports_online}
                    onChange={(e) => setForm((p) => ({ ...p, supports_online: e.target.checked }))}
                  />
                  Online / video consultations available
                </label>
              </div>

              <div className="space-y-1.5">
                <Label>Working days</Label>
                <div className="flex flex-wrap gap-1.5">
                  {WEEKDAYS.map((day) => {
                    const active = form.working_days.includes(day);
                    return (
                      <button
                        key={day}
                        type="button"
                        onClick={() => toggleWorkingDay(day)}
                        className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
                          active
                            ? 'border-[#5B7760] bg-[#5B7760] text-white'
                            : 'border-brand-border bg-brand-surface text-brand-muted hover:text-brand-text'
                        }`}
                      >
                        {day}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="grid gap-4 sm:grid-cols-3">
                <div className="space-y-1.5">
                  <Label htmlFor="doctor-start-time">Start time (24h)</Label>
                  <Input
                    id="doctor-start-time"
                    type="time"
                    value={form.start_time}
                    onChange={(e) => setForm((p) => ({ ...p, start_time: e.target.value }))}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="doctor-end-time">End time (24h)</Label>
                  <Input
                    id="doctor-end-time"
                    type="time"
                    value={form.end_time}
                    onChange={(e) => setForm((p) => ({ ...p, end_time: e.target.value }))}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="doctor-break-times">Break times (Optional)</Label>
                  <Input
                    id="doctor-break-times"
                    placeholder="13:00-14:00"
                    value={form.break_times}
                    onChange={(e) => setForm((p) => ({ ...p, break_times: e.target.value }))}
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="doctor-availability">Schedule summary / custom timings note</Label>
                <Input
                  id="doctor-availability"
                  maxLength={500}
                  placeholder="Mon-Fri: 4:00 PM - 8:00 PM, Sat: 11:00 AM - 3:00 PM"
                  value={form.availability}
                  onChange={(e) => setForm((p) => ({ ...p, availability: e.target.value }))}
                />
              </div>
            </section>

            {/* SECTION 4: PROFESSIONAL INFORMATION */}
            <section className="space-y-4 rounded-2xl border border-brand-border bg-brand-bg/50 p-4">
              <div className="flex items-center justify-between">
                <h3 className="flex items-center gap-2 font-display text-sm font-semibold text-brand-text">
                  <GraduationCap className="size-4 text-[#5B7760]" />
                  4. Professional Information
                </h3>
                <span className="font-data text-[10px] uppercase tracking-wider text-brand-muted">
                  Optional
                </span>
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="doctor-qualifications">Qualifications</Label>
                  <Input
                    id="doctor-qualifications"
                    maxLength={500}
                    placeholder="MBBS, FCPS (Dermatology)"
                    value={form.qualifications}
                    onChange={(e) => setForm((p) => ({ ...p, qualifications: e.target.value }))}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="doctor-certifications">Certifications / Fellowships</Label>
                  <Input
                    id="doctor-certifications"
                    maxLength={500}
                    placeholder="American Academy of Aesthetic Medicine"
                    value={form.certifications}
                    onChange={(e) => setForm((p) => ({ ...p, certifications: e.target.value }))}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="doctor-experience">Years of experience</Label>
                  <Input
                    id="doctor-experience"
                    type="number"
                    min={0}
                    max={80}
                    placeholder="10"
                    value={form.experience_years}
                    onChange={(e) => setForm((p) => ({ ...p, experience_years: e.target.value }))}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="doctor-languages">Languages spoken (comma separated)</Label>
                  <Input
                    id="doctor-languages"
                    placeholder="Urdu, English, Punjabi"
                    value={form.languages}
                    onChange={(e) => setForm((p) => ({ ...p, languages: e.target.value }))}
                  />
                </div>
                <div className="space-y-1.5 sm:col-span-2">
                  <Label htmlFor="doctor-keywords">
                    Clinic-approved routing keywords (comma separated)
                  </Label>
                  <Textarea
                    id="doctor-keywords"
                    rows={2}
                    placeholder="skin, acne, hair fall, PRP, جلد, دانے"
                    value={form.concern_keywords}
                    onChange={(e) => setForm((p) => ({ ...p, concern_keywords: e.target.value }))}
                  />
                  <p className="text-[11px] text-brand-muted">
                    Helps match a caller&apos;s concern to the right clinic doctor without making any
                    medical diagnosis.
                  </p>
                </div>
              </div>
            </section>

            {/* SECTION 5: BOOKING RULES */}
            <section className="space-y-4 rounded-2xl border border-brand-border bg-brand-bg/50 p-4">
              <div className="flex items-center justify-between">
                <h3 className="flex items-center gap-2 font-display text-sm font-semibold text-brand-text">
                  <ShieldCheck className="size-4 text-[#5B7760]" />
                  5. Booking Rules
                </h3>
                <span className="font-data text-[10px] uppercase tracking-wider text-brand-muted">
                  Optional
                </span>
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="doctor-slot-duration">Default appointment duration (minutes)</Label>
                  <Input
                    id="doctor-slot-duration"
                    type="number"
                    min={5}
                    max={180}
                    placeholder="Clinic default (30)"
                    value={form.slot_duration_minutes}
                    onChange={(e) =>
                      setForm((p) => ({ ...p, slot_duration_minutes: e.target.value }))
                    }
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="doctor-max-per-slot">Max appointments per time slot</Label>
                  <Input
                    id="doctor-max-per-slot"
                    type="number"
                    min={1}
                    max={20}
                    value={form.max_appointments_per_slot}
                    onChange={(e) =>
                      setForm((p) => ({ ...p, max_appointments_per_slot: e.target.value }))
                    }
                  />
                </div>
                <div className="space-y-1.5 sm:col-span-2">
                  <Label htmlFor="doctor-followup-rules">Follow-up booking rules</Label>
                  <Input
                    id="doctor-followup-rules"
                    maxLength={500}
                    placeholder="e.g., Follow-up fee applies within 14 days of initial consultation."
                    value={form.followup_rules}
                    onChange={(e) => setForm((p) => ({ ...p, followup_rules: e.target.value }))}
                  />
                </div>
                <div className="space-y-1.5 sm:col-span-2">
                  <Label htmlFor="doctor-cancel-policy">Cancellation policy</Label>
                  <Input
                    id="doctor-cancel-policy"
                    maxLength={500}
                    placeholder="e.g., Please inform the clinic at least 4 hours in advance to cancel or reschedule."
                    value={form.cancellation_policy}
                    onChange={(e) =>
                      setForm((p) => ({ ...p, cancellation_policy: e.target.value }))
                    }
                  />
                </div>
                <div className="space-y-1.5 sm:col-span-2">
                  <Label htmlFor="doctor-restrictions">Additional booking restrictions</Label>
                  <Input
                    id="doctor-restrictions"
                    maxLength={500}
                    placeholder="e.g., Bring previous lab reports for first consultation; procedures require initial assessment."
                    value={form.booking_restrictions}
                    onChange={(e) =>
                      setForm((p) => ({ ...p, booking_restrictions: e.target.value }))
                    }
                  />
                </div>
              </div>
            </section>

            <div className="flex justify-end gap-2 pt-1">
              <Button
                type="button"
                variant="ghost"
                disabled={saving}
                onClick={() => setOpen(false)}
              >
                Cancel
              </Button>
              <Button
                disabled={saving}
                type="submit"
                className="rounded-full bg-[#5B7760] px-6 text-white hover:bg-[#4c6651]"
              >
                {saving ? 'Saving...' : 'Save doctor profile'}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
