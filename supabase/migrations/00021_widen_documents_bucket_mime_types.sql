-- ============================================================================
-- 00021_widen_documents_bucket_mime_types.sql
-- Allow Word/Excel/PowerPoint (.docx/.xlsx/.pptx) in the private documents
-- bucket alongside the original PDF/JPG/PNG (00006). The app previews these
-- inline via an embedded viewer, so staff without Microsoft Office installed
-- can still read them inside RCA. Signing remains PDF-only (app-enforced).
-- ============================================================================

update storage.buckets
   set allowed_mime_types = array[
     'application/pdf',
     'image/jpeg',
     'image/png',
     'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
     'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
     'application/vnd.openxmlformats-officedocument.presentationml.presentation'
   ]
 where id = 'documents';
