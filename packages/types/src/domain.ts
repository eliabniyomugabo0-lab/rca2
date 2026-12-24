/**
 * RCA Management System — domain entity types.
 *
 * These interfaces mirror the PostgreSQL tables created in
 * `supabase/migrations/00001_initial_schema.sql`. They describe rows as the
 * database returns them (snake_case, ISO timestamps as strings).
 *
 * Application-level DTOs that rename or reshape these live in `./dto.ts`.
 */

import type {
  AnnouncementAudience,
  AuditAction,
  CorrectionField,
  CorrectionStatus,
  DocumentCategory,
  DocumentSource,
  DocumentStatus,
  DocumentStepStatus,
  DocumentVerificationStatus,
  EducationLevel,
  EmployeeStatus,
  EmploymentChangeType,
  EmploymentType,
  EventStatus,
  FacilityCondition,
  FacilityStatus,
  FacilityType,
  Gender,
  GranteeKind,
  InventoryCondition,
  InventoryTransactionStatus,
  InventoryTransactionType,
  MaintenancePriority,
  MaintenanceStatus,
  MaritalStatus,
  NotificationType,
  NotificationPriority,
  PositionStatus,
  SignatureMethod,
  SignaturePlacement,
  SigningAction,
  SystemRole,
  TaskPriority,
  TaskSource,
  TaskStatus,
  UserStatus,
  VacancyStatus,
  WorkflowStepKind,
} from './enums';

/** UUID string, e.g. `3f8b1c9e-...`. */
export type UUID = string;

/** ISO-8601 timestamp string as returned by PostgREST, e.g. `2026-12-11T09:00:00+00:00`. */
export type Timestamp = string;

/** ISO-8601 date string, e.g. `2026-12-11`. */
export type DateString = string;

/* ------------------------------------------------------------------ */
/* Identity                                                            */
/* ------------------------------------------------------------------ */

/** A system role definition. */
export interface Role {
  id: UUID;
  name: SystemRole;
  display_name: string;
  description: string | null;
  is_system: boolean;
  created_at: Timestamp;
}

/** A granular permission, e.g. `tasks.create`. */
export interface Permission {
  id: UUID;
  code: string;
  module: string;
  description: string | null;
}

/** Role → permission mapping. */
export interface RolePermission {
  role_id: UUID;
  permission_id: UUID;
}

/**
 * A user profile — the application-facing view of an authenticated user.
 * Backed by `auth.users` via trigger; passwords are never stored here.
 */
export interface Profile {
  id: UUID;
  first_name: string;
  last_name: string;
  email: string;
  phone: string | null;
  avatar_url: string | null;
  /** Job title / position, e.g. "Groundskeeper". */
  position: string | null;
  /** Optional internal employee number. */
  employee_number: string | null;
  status: UserStatus;
  employee_status: EmployeeStatus;
  hire_date: DateString | null;
  bio: string | null;
  department_id: UUID | null;
  role: SystemRole;
  /* Profile completion (migration 00004) */
  middle_name: string | null;
  legal_name: string | null;
  date_of_birth: DateString | null;
  gender: Gender | null;
  marital_status: MaritalStatus | null;
  alternate_phone: string | null;
  personal_email: string | null;
  residential_address: string | null;
  employment_type: EmploymentType;
  position_status: PositionStatus;
  work_location: string | null;
  contract_start_date: DateString | null;
  contract_end_date: DateString | null;
  supervisor_id: UUID | null;
  last_seen_at: Timestamp | null;
  created_at: Timestamp;
  updated_at: Timestamp;
}

/* ------------------------------------------------------------------ */
/* Departments (FR-03)                                                 */
/* ------------------------------------------------------------------ */

export interface Department {
  id: UUID;
  name: string;
  code: string;
  description: string | null;
  head_id: UUID | null;
  is_active: boolean;
  created_at: Timestamp;
  updated_at: Timestamp;
}

/* ------------------------------------------------------------------ */
/* Staff profile completion (migration 00004)                          */
/* ------------------------------------------------------------------ */

export interface StaffEducation {
  id: UUID;
  profile_id: UUID;
  institution: string;
  level: EducationLevel;
  qualification: string | null;
  field_of_study: string | null;
  start_year: number | null;
  end_year: number | null;
  certificate_document_id: UUID | null;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface StaffExperience {
  id: UUID;
  profile_id: UUID;
  employer: string;
  position: string;
  industry: string | null;
  start_date: DateString;
  end_date: DateString | null;
  responsibilities: string | null;
  skills: string | null;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface StaffDocument {
  id: UUID;
  profile_id: UUID;
  title: string;
  category: DocumentCategory;
  storage_path: string;
  file_name: string;
  mime_type: string;
  file_size_bytes: number;
  issue_date: DateString | null;
  expiry_date: DateString | null;
  uploaded_by: UUID | null;
  verification_status: DocumentVerificationStatus;
  verification_notes: string | null;
  verified_by: UUID | null;
  verified_at: Timestamp | null;
  version: number;
  supersedes_id: UUID | null;
  is_current: boolean;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface StaffEmergencyContact {
  id: UUID;
  profile_id: UUID;
  full_name: string;
  relationship: string;
  primary_phone: string;
  alternate_phone: string | null;
  address: string | null;
  is_primary: boolean;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface StaffEmploymentHistory {
  id: UUID;
  profile_id: UUID;
  previous_position: string | null;
  previous_department_id: UUID | null;
  new_position: string | null;
  new_department_id: UUID | null;
  previous_role: string | null;
  new_role: string | null;
  previous_employee_status: string | null;
  new_employee_status: string | null;
  previous_position_status: string | null;
  new_position_status: string | null;
  effective_date: DateString;
  end_date: DateString | null;
  change_type: EmploymentChangeType;
  reason: string | null;
  changed_by: UUID | null;
  created_at: Timestamp;
}

export interface StaffCorrectionRequest {
  id: UUID;
  profile_id: UUID;
  field_name: CorrectionField;
  requested_value: string;
  reason: string | null;
  status: CorrectionStatus;
  requested_by: UUID | null;
  reviewed_by: UUID | null;
  reviewed_at: Timestamp | null;
  review_notes: string | null;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface Vacancy {
  id: UUID;
  title: string;
  department_id: UUID | null;
  description: string | null;
  qualifications: string | null;
  employment_type: EmploymentType;
  positions_count: number;
  status: VacancyStatus;
  posted_date: DateString;
  closing_date: DateString | null;
  created_by: UUID | null;
  created_at: Timestamp;
  updated_at: Timestamp;
}

/* ------------------------------------------------------------------ */
/* Document management (migrations 00006/00007)                        */
/* ------------------------------------------------------------------ */

export interface DocumentCategoryRecord {
  id: UUID;
  code: string;
  display_name: string;
  description: string | null;
  source_kind: 'internal' | 'external' | 'both';
  is_confidential: boolean;
  is_active: boolean;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface Document {
  id: UUID;
  reference_number: string | null;
  title: string;
  category_id: UUID;
  source: DocumentSource;
  department_id: UUID | null;
  profile_id: UUID | null;
  status: DocumentStatus;
  current_version_id: UUID | null;
  workflow_id: UUID | null;
  author_id: UUID | null;
  submitted_at: Timestamp | null;
  issued_at: Timestamp | null;
  issued_by: UUID | null;
  issued_by_position: string | null;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface DocumentVersion {
  id: UUID;
  document_id: UUID;
  version: number;
  storage_path: string;
  file_name: string;
  mime_type: string;
  file_size_bytes: number;
  sha256: string | null;
  uploaded_by: UUID | null;
  created_at: Timestamp;
}

export interface DocumentWorkflow {
  id: UUID;
  category_id: UUID;
  department_id: UUID | null;
  name: string;
  is_active: boolean;
  created_by: UUID | null;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface WorkflowStep {
  id: UUID;
  workflow_id: UUID;
  step_order: number;
  kind: WorkflowStepKind;
  title: string;
  assignee_kind: GranteeKind;
  assignee_ref: string;
  required: boolean;
  parallel_group: number | null;
  signature_placement: SignaturePlacement;
  created_at: Timestamp;
}

export interface DocumentStep {
  id: UUID;
  document_id: UUID;
  workflow_step_id: UUID | null;
  kind: WorkflowStepKind;
  title: string;
  assignee_kind: GranteeKind;
  assignee_ref: string;
  required: boolean;
  seq: number;
  parallel_group: number | null;
  signature_placement: SignaturePlacement;
  status: DocumentStepStatus;
  acted_by: UUID | null;
  acted_at: Timestamp | null;
  version_id: UUID | null;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface DocumentApproval {
  id: UUID;
  document_id: UUID;
  version_id: UUID | null;
  step_id: UUID | null;
  actor_id: UUID | null;
  decision: 'review' | 'approve' | 'reject' | 'changes_requested';
  notes: string | null;
  acted_at: Timestamp;
}

export interface DocumentAccessPermission {
  id: UUID;
  document_id: UUID;
  grantee_kind: GranteeKind;
  grantee_ref: string;
  access: 'read' | 'write';
  granted_by: UUID | null;
  created_at: Timestamp;
}

export interface SigningAuthorityGrant {
  id: UUID;
  category_id: UUID;
  action: SigningAction;
  grantee_kind: GranteeKind;
  grantee_ref: string;
  granted_by: UUID | null;
  created_at: Timestamp;
}

export interface StaffSignatureProfile {
  id: UUID;
  profile_id: UUID;
  display_name: string;
  official_position: string;
  department_id: UUID | null;
  signature_path: string;
  mime_type: string;
  file_size_bytes: number;
  registered_at: Timestamp;
  verification_status: DocumentVerificationStatus;
  verification_notes: string | null;
  verified_by: UUID | null;
  verified_at: Timestamp | null;
  is_active: boolean;
  revoked_at: Timestamp | null;
  revoked_by: UUID | null;
  revocation_reason: string | null;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface DocumentSignature {
  id: UUID;
  document_id: UUID;
  version_id: UUID;
  step_id: UUID | null;
  signer_id: UUID;
  signature_profile_id: UUID;
  signer_name: string;
  signer_position: string;
  signer_department_id: UUID | null;
  method: SignatureMethod;
  document_hash: string;
  signed_at: Timestamp;
  status: 'valid' | 'revoked';
  revoked_at: Timestamp | null;
  revoked_by: UUID | null;
  revocation_reason: string | null;
}

export interface DocumentTemplate {
  id: UUID;
  name: string;
  category_id: UUID;
  department_id: UUID | null;
  title_template: string | null;
  description: string | null;
  storage_path: string | null;
  file_name: string | null;
  mime_type: string | null;
  file_size_bytes: number | null;
  created_by: UUID | null;
  is_active: boolean;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface DocumentAttachment {
  id: UUID;
  document_id: UUID;
  storage_path: string;
  file_name: string;
  mime_type: string;
  file_size_bytes: number;
  uploaded_by: UUID | null;
  created_at: Timestamp;
}

export interface DepartmentMember {
  id: UUID;
  department_id: UUID;
  profile_id: UUID;
  title: string | null;
  is_primary: boolean;
  joined_at: Timestamp;
  left_at: Timestamp | null;
}

/* ------------------------------------------------------------------ */
/* Tasks (FR-04)                                                       */
/* ------------------------------------------------------------------ */

export interface Task {
  id: UUID;
  reference: string;
  title: string;
  description: string | null;
  status: TaskStatus;
  priority: TaskPriority;
  source: TaskSource;
  created_by: UUID;
  department_id: UUID | null;
  start_date: DateString | null;
  due_date: DateString | null;
  completed_at: Timestamp | null;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface TaskAssignment {
  id: UUID;
  task_id: UUID;
  profile_id: UUID;
  assigned_by: UUID;
  assigned_at: Timestamp;
}

export interface TaskComment {
  id: UUID;
  task_id: UUID;
  author_id: UUID;
  body: string;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface TaskAttachment {
  id: UUID;
  task_id: UUID;
  uploaded_by: UUID;
  file_name: string;
  /** Storage object path inside the task-attachments bucket. */
  storage_path: string;
  file_size: number;
  mime_type: string;
  created_at: Timestamp;
}

export interface TaskSubmission {
  id: UUID;
  task_id: UUID;
  submitted_by: UUID;
  notes: string | null;
  status: 'pending' | 'approved' | 'rejected';
  reviewed_by: UUID | null;
  reviewed_at: Timestamp | null;
  review_notes: string | null;
  created_at: Timestamp;
}

/** Full task state returned to detail views (joins flattened). */
export interface TaskWithRelations extends Task {
  assignments: (TaskAssignment & {
    profile: Pick<Profile, 'id' | 'first_name' | 'last_name' | 'avatar_url' | 'position'>;
  })[];
  department: Pick<Department, 'id' | 'name' | 'code'> | null;
  creator: Pick<Profile, 'id' | 'first_name' | 'last_name' | 'avatar_url'>;
  submission: TaskSubmission | null;
}

/* ------------------------------------------------------------------ */
/* Inventory (FR-05)                                                   */
/* ------------------------------------------------------------------ */

export interface InventoryCategory {
  id: UUID;
  name: string;
  code: string;
  description: string | null;
  created_at: Timestamp;
}

export interface InventoryItem {
  id: UUID;
  name: string;
  code: string;
  category_id: UUID | null;
  quantity: number;
  unit: string;
  /** Quantity at or below which a low-stock alert is raised. */
  minimum_stock: number;
  condition: InventoryCondition;
  location: string | null;
  notes: string | null;
  /** Storage path inside the `inventory-images` bucket (migration 00012).
   *  Optional so pre-migration rows (column absent) still type-check. */
  image_path?: string | null;
  is_active: boolean;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface InventoryTransaction {
  id: UUID;
  item_id: UUID;
  type: InventoryTransactionType;
  quantity: number;
  condition_before: InventoryCondition | null;
  condition_after: InventoryCondition | null;
  status: InventoryTransactionStatus;
  reference: string | null;
  notes: string | null;
  performed_by: UUID;
  approved_by: UUID | null;
  created_at: Timestamp;
}

/* ------------------------------------------------------------------ */
/* Facilities & maintenance (FR-06)                                    */
/* ------------------------------------------------------------------ */

export interface Facility {
  id: UUID;
  name: string;
  type: FacilityType;
  location: string | null;
  condition: FacilityCondition;
  status: FacilityStatus;
  capacity: number | null;
  description: string | null;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface MaintenanceRequest {
  id: UUID;
  reference: string;
  facility_id: UUID | null;
  title: string;
  description: string | null;
  status: MaintenanceStatus;
  priority: MaintenancePriority;
  reported_by: UUID;
  assigned_to: UUID | null;
  scheduled_date: DateString | null;
  completed_at: Timestamp | null;
  resolution_notes: string | null;
  created_at: Timestamp;
  updated_at: Timestamp;
}

/* ------------------------------------------------------------------ */
/* Events                                                              */
/* ------------------------------------------------------------------ */

export interface Event {
  id: UUID;
  title: string;
  description: string | null;
  start_date: Timestamp;
  end_date: Timestamp | null;
  location: string | null;
  status: EventStatus;
  created_by: UUID;
  created_at: Timestamp;
  updated_at: Timestamp;
}

/* ------------------------------------------------------------------ */
/* Notifications & announcements (FR-07)                                */
/* ------------------------------------------------------------------ */

export interface Notification {
  id: UUID;
  user_id: UUID;
  type: NotificationType;
  priority: NotificationPriority;
  title: string;
  body: string | null;
  /** In-app route the notification opens. */
  link: string | null;
  read_at: Timestamp | null;
  created_at: Timestamp;
}

export interface Announcement {
  id: UUID;
  title: string;
  body: string;
  audience: AnnouncementAudience;
  department_id: UUID | null;
  published_by: UUID;
  published_at: Timestamp;
  created_at: Timestamp;
}

/* ------------------------------------------------------------------ */
/* Audit (FR-08 / security)                                            */
/* ------------------------------------------------------------------ */

export interface AuditLog {
  id: UUID;
  user_id: UUID | null;
  action: AuditAction;
  table_name: string | null;
  record_id: UUID | null;
  old_data: Record<string, unknown> | null;
  new_data: Record<string, unknown> | null;
  ip_address: string | null;
  user_agent: string | null;
  created_at: Timestamp;
}
