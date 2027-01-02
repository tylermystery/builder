-- Signing in by text, and with emojis. A request is for an email address or a phone number.
-- code_kind: 'digits' (six numbers we made), 'emoji' (three emojis) or 'verify' (the text
-- provider made the numbers and checks them, so code_hash holds nothing useful).
ALTER TABLE email_sign_in_requests ALTER COLUMN email DROP NOT NULL;
ALTER TABLE email_sign_in_requests ADD COLUMN IF NOT EXISTS phone TEXT;
ALTER TABLE email_sign_in_requests ADD COLUMN IF NOT EXISTS code_kind TEXT NOT NULL DEFAULT 'digits';
