export type SentimentType = "positive" | "neutral" | "negative";
export type KnowledgeDocType = "pdf" | "docx" | "txt" | "url" | "faq" | "note";

export type UserRow = {
  id: string;
  clerk_id: string;
  email: string;
  name: string | null;
  plan: string;
  created_at: string;
};

export type AgentRow = {
  id: string;
  user_id: string;
  name: string;
  description: string | null;
  system_prompt: string | null;
  voice: string;
  language: string;
  greeting: string | null;
  is_active: boolean;
  business_type: string | null;
  timezone: string;
  share_token: string;
  created_at: string;
  updated_at: string;
};

export type ConversationRow = {
  id: string;
  call_sid: string | null;
  agent_id: string;
  user_id: string;
  transcript: Record<string, unknown>[];
  duration_seconds: number | null;
  sentiment: SentimentType | null;
  lead_score: number;
  intent: string | null;
  status: string;
  created_at: string;
};

export type LeadRow = {
  id: string;
  user_id: string;
  agent_id: string;
  conversation_id: string | null;
  name: string | null;
  email: string | null;
  phone: string | null;
  tags: string[];
  status: string;
  notes: string | null;
  lead_score: number;
  created_at: string;
};

export type BookingSource =
  | "ai_voice_call"
  | "manual_dashboard"
  | "legacy_voice_call";

export type VisitType = "initial" | "followup";
export type ConsultationMode = "in_person" | "online";

export type DoctorServiceFee = {
  id: string;
  name: string;
  fee: number | null;
  followup_fee?: number | null;
  duration_minutes?: number | null;
  mode?: "both" | "in_person" | "online";
};

export type AppointmentStatus =
  | "requested"
  | "pending"
  | "confirmed"
  | "rescheduled"
  | "completed"
  | "cancelled";

export type AppointmentSnapshot = {
  doctor_name?: string | null;
  doctor_id?: string | null;
  service?: string | null;
  requested_time?: string | null;
  scheduled_at?: string | null;
  status?: AppointmentStatus | string | null;
};

export type AppointmentModification = {
  changed_at: string;
  actor: "voice_agent" | "clinic_staff";
  action: "rescheduled" | "doctor_changed" | "service_changed" | "modified" | "cancelled" | "confirmed";
  previous: AppointmentSnapshot;
  updated: AppointmentSnapshot;
  note?: string | null;
};

export type AppointmentRow = {
  id: string;
  reference_code?: string | null;
  legacy_reference_code?: string | null;
  user_id: string;
  agent_id: string;
  conversation_id: string | null;
  lead_id: string | null;
  customer_name: string | null;
  customer_phone: string | null;
  customer_email: string | null;
  service: string | null;
  requested_time: string | null;
  scheduled_at: string | null;
  status: AppointmentStatus;
  notes: string | null;
  modification_history?: AppointmentModification[];
  created_at: string;
  updated_at: string;
  whatsapp_consent: boolean;
  whatsapp_status: string;
  whatsapp_message_id: string | null;
  whatsapp_error: string | null;
  whatsapp_sent_at: string | null;
  whatsapp_retry_count?: number;
  booking_source?: BookingSource | string | null;
  visit_type?: VisitType | string | null;
  consultation_mode?: ConsultationMode | string | null;
  quoted_fee?: string | null;
  requested_doctor: string | null;
  patient_concern: string | null;
  call_summary: string | null;
  doctor_id: string | null;
  doctor_name: string | null;
};

export type ClinicService = {
  id: string;
  name: string;
  category: string;
  description: string;
  fee: string;
  duration_minutes: number | null;
  doctor_ids?: string[];
};

export type DoctorRow = {
  id: string;
  user_id: string;
  name: string;
  title?: string;
  specialty: string;
  additional_specialties?: string[];
  qualifications: string;
  certifications?: string;
  experience_years: number;
  description: string;
  photo_url: string | null;
  availability: string;
  working_days?: string[];
  start_time?: string;
  end_time?: string;
  break_times?: string;
  supports_in_person?: boolean;
  supports_online?: boolean;
  fee_currency?: string;
  initial_consultation_fee?: number | null;
  followup_fee?: number | null;
  online_consultation_fee?: number | null;
  services_offered?: DoctorServiceFee[];
  consultation_fee?: string;
  slot_duration_minutes?: number | null;
  max_appointments_per_slot?: number;
  followup_rules?: string;
  cancellation_policy?: string;
  booking_restrictions?: string;
  languages: string[];
  concern_keywords: string[];
  is_active: boolean;
  created_at: string;
  updated_at: string;
};
export type PublicDoctor = Omit<DoctorRow, 'user_id' | 'created_at' | 'updated_at' | 'is_active'>;

export type ClinicProfileRow = {
  user_id: string;
  clinic_name: string;
  address: string;
  phone: string;
  opening_hours: string;
  timezone: string;
  services?: ClinicService[];
  default_slot_minutes?: number;
  off_days?: string;
  booking_rules?: string;
  custom_instructions?: string;
  staff_notify_phone?: string | null;
  staff_webhook_url?: string | null;
  auto_send_whatsapp?: boolean;
  updated_at: string;
};

export type PhoneNumberRow = {
  id: string;
  user_id: string;
  agent_id: string | null;
  phone_number: string;
  provider: string;
  created_at: string;
};

export type KnowledgeDocRow = {
  id: string;
  agent_id: string;
  type: KnowledgeDocType;
  name: string;
  content: string | null;
  url: string | null;
  created_at: string;
};

export interface Database {
  public: {
    Tables: {
      doctors: {
        Row: DoctorRow;
        Insert: Partial<DoctorRow> & { user_id: string; name: string; specialty: string };
        Update: Partial<DoctorRow>;
        Relationships: [];
      };
      clinic_profiles: {
        Row: ClinicProfileRow;
        Insert: Omit<ClinicProfileRow, 'updated_at'> & { updated_at?: string };
        Update: Partial<ClinicProfileRow>;
        Relationships: [];
      };
      users: {
        Row: UserRow;
        Insert: Partial<UserRow> & { clerk_id: string; email: string };
        Update: Partial<UserRow>;
        Relationships: [];
      };
      agents: {
        Row: AgentRow;
        Insert: Partial<AgentRow> & { user_id: string; name: string };
        Update: Partial<AgentRow>;
        Relationships: [];
      };
      conversations: {
        Row: ConversationRow;
        Insert: Partial<ConversationRow> & { agent_id: string; user_id: string };
        Update: Partial<ConversationRow>;
        Relationships: [];
      };
      leads: {
        Row: LeadRow;
        Insert: Partial<LeadRow> & { user_id: string; agent_id: string };
        Update: Partial<LeadRow>;
        Relationships: [];
      };
      appointments: {
        Row: AppointmentRow;
        Insert: Partial<AppointmentRow> & { user_id: string; agent_id: string };
        Update: Partial<AppointmentRow>;
        Relationships: [];
      };
      phone_numbers: {
        Row: PhoneNumberRow;
        Insert: Partial<PhoneNumberRow> & { user_id: string; phone_number: string };
        Update: Partial<PhoneNumberRow>;
        Relationships: [];
      };
      knowledge_docs: {
        Row: KnowledgeDocRow;
        Insert: Partial<KnowledgeDocRow> & {
          agent_id: string;
          type: KnowledgeDocType;
          name: string;
        };
        Update: Partial<KnowledgeDocRow>;
        Relationships: [];
      };
    };
    Views: Record<string, never>;
    Functions: Record<string, never>;
    Enums: Record<string, never>;
    CompositeTypes: Record<string, never>;
  };
}
