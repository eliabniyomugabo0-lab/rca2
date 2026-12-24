# Sample files for testing uploads

Small, simple files for exercising every upload flow in the RCA system.
They live at the repository root (not in `apps/web/public/`, so they are
never shipped in the web bundle) and can be picked from your local disk in
any file dialog.

| File | Type | Use it for |
| --- | --- | --- |
| `RCA_Sample_Document.pdf` | PDF, 1 page | Documents → New document (version upload); task attachments |
| `RCA_Sample_Letter.docx` | Word (.docx) | Documents → New document; task attachments |
| `RCA_Sample_Inventory.xlsx` | Excel (.xlsx) | Documents / task attachments |
| `RCA_Sample_Inventory.csv` | CSV | Spreadsheet import contents check (open in Excel/Sheets) |
| `RCA_Sample_Note.txt` | Plain text | Task attachments; staff document uploads |
| `RCA_Sample_Signature.png` | PNG 800×240 | Settings → Signatures (signature enrolment — PNG only) |
| `RCA_Sample_Photo.jpg` | JPEG photo | Staff profile avatar; inventory item photo (copy of the landing stadium photo) |

## Accepted upload constraints (from `@rca/config`)

- **Avatars:** JPEG/PNG/WebP, max 2 MB — `RCA_Sample_Photo.jpg` (30 KB)
- **Task attachments:** PDF, DOCX, XLSX, TXT, JPEG/PNG/WebP, max 10 MB
- **Signature profiles:** PNG only (transparent or white background works;
  `RCA_Sample_Signature.png` is a drawn sample stroke, replace with a real
  signature scan/photo for production use)
- **Document versions:** PDF/images/Office formats per the DMS mime
  allow-list in `@rca/validation`

All samples are far below the size limits. The PDF/DOCX/XLSX files are
minimal valid documents generated for testing — replace with real content
when testing business flows (e.g. a real contract PDF for an approval
workflow with signers, or a real avatar photo for a staff profile).
