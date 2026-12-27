/**
 * Document management (DMS) schemas: categories, workflows, authority
 * grants, signature enrolment and document actions. Mirrors migrations
 * 00006/00007 CHECK constraints — keep both in sync.
 */

import { z } from 'zod';
import { isoDateSchema, uuidSchema } from './common';

export const documentSourceEnum = z.enum(['internal', 'external']);
export const workflowKindEnum = z.enum(['review', 'approve', 'sign', 'verify', 'issue']);
export const granteeKindEnum = z.enum(['user', 'role', 'department']);
export const signingActionEnum = z.enum([
  'create',
  'upload',
  'review',
  'approve',
  'sign',
  'issue',
  'verify',
  'confidential_read',
]);
/**
 * File types accepted for DMS documents/attachments. Office OpenXML formats
 * (Word/Excel/PowerPoint) are included so staff without Microsoft Office
 * installed can still preview them in-app via the embedded viewer; signing
 * remains PDF-only (enforced in the signing action, not here).
 */
export const dmsMimeEnum = z.enum([
  'application/pdf',
  'image/jpeg',
  'image/png',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
]);

/** Category registry entry (administrator-managed). */
export const documentCategorySchema = z.object({
  code: z
    .string()
    .trim()
    .regex(/^[a-z_]+$/, 'Use lowercase letters and underscores only')
    .max(40),
  displayName: z.string().trim().min(2, 'Display name is required').max(80),
  description: z.string().trim().max(500).optional().or(z.literal('')),
  sourceKind: z.enum(['internal', 'external', 'both']).default('internal'),
  isConfidential: z.boolean().optional(),
  isActive: z.boolean().optional(),
});
export type DocumentCategoryInput = z.infer<typeof documentCategorySchema>;

/** One configurable workflow step. */
export const workflowStepInputSchema = z.object({
  kind: workflowKindEnum,
  title: z.string().trim().min(2, 'Step title is required').max(120),
  assigneeKind: granteeKindEnum,
  assigneeRef: z.string().trim().min(1, 'Choose who this step belongs to').max(100),
  required: z.boolean().optional(),
  parallelGroup: z.coerce.number().int().min(1).max(50).nullable().optional(),
  signaturePlacement: z
    .enum(['last_bottom_right', 'first_bottom_right', 'last_bottom_left'])
    .optional(),
});
export type WorkflowStepInput = z.infer<typeof workflowStepInputSchema>;

/** Workflow definition: ordered steps for a category (optionally department-scoped). */
export const workflowSchema = z.object({
  categoryId: uuidSchema,
  departmentId: uuidSchema.optional().or(z.literal('')),
  name: z.string().trim().min(2, 'Workflow name is required').max(120),
  isActive: z.boolean().optional(),
  steps: z.array(workflowStepInputSchema).min(1, 'Add at least one step').max(20),
});
export type WorkflowInput = z.infer<typeof workflowSchema>;

/** Per-category signing-authority grant (administrator-managed). */
export const authorityGrantSchema = z.object({
  categoryId: uuidSchema,
  action: signingActionEnum,
  granteeKind: granteeKindEnum,
  granteeRef: z.string().trim().min(1, 'Choose who receives this authority').max(100),
});
export type AuthorityGrantInput = z.infer<typeof authorityGrantSchema>;

/** Create a DMS document draft (file/version registration follows). */
export const documentCreateSchema = z.object({
  title: z.string().trim().min(2, 'Title is required').max(200),
  categoryId: uuidSchema,
  source: documentSourceEnum.default('internal'),
  departmentId: uuidSchema.optional().or(z.literal('')),
  profileId: uuidSchema.optional().or(z.literal('')),
});
export type DocumentCreateInput = z.infer<typeof documentCreateSchema>;

/** Register a new file version after upload to the documents bucket. */
export const documentVersionSchema = z.object({
  storagePath: z.string().trim().min(1).max(500),
  fileName: z.string().trim().min(1).max(255),
  mimeType: dmsMimeEnum,
  fileSizeBytes: z.number().int().positive().max(10485760, 'File must be 10 MB or smaller'),
});
export type DocumentVersionInput = z.infer<typeof documentVersionSchema>;

/** Reviewer/approver decision on a workflow step. */
export const documentReviewSchema = z.object({
  decision: z.enum(['approve', 'reject', 'changes_requested']),
  notes: z.string().trim().max(1000).optional().or(z.literal('')),
});
export type DocumentReviewInput = z.infer<typeof documentReviewSchema>;

/** Per-document ACL grant. */
export const documentAclSchema = z.object({
  granteeKind: granteeKindEnum,
  granteeRef: z.string().trim().min(1, 'Choose who receives access').max(100),
  access: z.enum(['read', 'write']),
});
export type DocumentAclInput = z.infer<typeof documentAclSchema>;

/** Signature profile enrolment (asset already uploaded to signatures bucket). */
export const signatureProfileSchema = z.object({
  displayName: z.string().trim().min(2, 'Display name is required').max(161),
  officialPosition: z.string().trim().min(2, 'Official position is required').max(120),
  departmentId: uuidSchema.optional().or(z.literal('')),
  signaturePath: z.string().trim().min(1).max(500),
  fileName: z.string().trim().min(1).max(255),
  mimeType: z.literal('image/png'),
  fileSizeBytes: z.number().int().positive().max(2097152, 'Signature image must be 2 MB or smaller'),
});
export type SignatureProfileInput = z.infer<typeof signatureProfileSchema>;

/** Verification decision for a signature profile (authorised verifiers). */
export const verifySignatureProfileSchema = z.object({
  status: z.enum(['verified', 'rejected']),
  notes: z.string().trim().max(500).optional().or(z.literal('')),
});
export type VerifySignatureProfileInput = z.infer<typeof verifySignatureProfileSchema>;

/** Revocation of a signed document or an active signature profile. */
export const revokeSchema = z.object({
  reason: z.string().trim().min(2, 'Give a reason').max(500),
});
export type RevokeInput = z.infer<typeof revokeSchema>;

/** Reusable document template (optional starter PDF file). */
export const documentTemplateSchema = z.object({
  name: z.string().trim().min(2, 'Name is required').max(120),
  categoryId: uuidSchema,
  departmentId: uuidSchema.optional().or(z.literal('')),
  titleTemplate: z.string().trim().max(200).optional().or(z.literal('')),
  description: z.string().trim().max(1000).optional().or(z.literal('')),
  storagePath: z.string().trim().max(500).optional().or(z.literal('')),
  fileName: z.string().trim().max(255).optional().or(z.literal('')),
  mimeType: dmsMimeEnum.optional().or(z.literal('')),
  fileSizeBytes: z.number().int().positive().max(10485760).optional(),
});
export type DocumentTemplateInput = z.infer<typeof documentTemplateSchema>;

/** Supporting attachment metadata (file already uploaded). */
export const documentAttachmentSchema = z.object({
  storagePath: z.string().trim().min(1).max(500),
  fileName: z.string().trim().min(1).max(255),
  mimeType: dmsMimeEnum,
  fileSizeBytes: z.number().int().positive().max(10485760, 'File must be 10 MB or smaller'),
});
export type DocumentAttachmentInput = z.infer<typeof documentAttachmentSchema>;
