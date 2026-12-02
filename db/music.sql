-- Idempotent MUSIC_DB baseline. Existing production tables were initialized
-- manually before per-binding migration directories were introduced.
CREATE TABLE IF NOT EXISTS music_interest (
  release_id TEXT NOT NULL, email TEXT NOT NULL, interest TEXT NOT NULL,
  merchandise TEXT NOT NULL, suggestion TEXT NOT NULL,
  consent_version TEXT NOT NULL, updated_at TEXT NOT NULL,
  PRIMARY KEY (release_id, email)
);
CREATE TABLE IF NOT EXISTS music_events (
  release_id TEXT NOT NULL, recording_id TEXT NOT NULL, session_id TEXT NOT NULL,
  medium TEXT NOT NULL CHECK(medium IN ('audio','video')),
  event TEXT NOT NULL CHECK(event IN ('start','listen30')), occurred_at TEXT NOT NULL,
  PRIMARY KEY (release_id, recording_id, session_id, medium, event)
);
CREATE INDEX IF NOT EXISTS music_events_date ON music_events(occurred_at);
CREATE TABLE IF NOT EXISTS music_event_daily (
  day TEXT NOT NULL, release_id TEXT NOT NULL, recording_id TEXT NOT NULL,
  medium TEXT NOT NULL CHECK(medium IN ('audio','video')),
  event TEXT NOT NULL CHECK(event IN ('start','listen30')),
  count INTEGER NOT NULL CHECK(count > 0),
  PRIMARY KEY (day, release_id, recording_id, medium, event)
);
CREATE TRIGGER IF NOT EXISTS music_events_archive_before_delete
BEFORE DELETE ON music_events
BEGIN
  INSERT INTO music_event_daily (day,release_id,recording_id,medium,event,count)
  VALUES (substr(OLD.occurred_at,1,10),OLD.release_id,OLD.recording_id,OLD.medium,OLD.event,1)
  ON CONFLICT(day,release_id,recording_id,medium,event)
  DO UPDATE SET count = count + 1;
END;

CREATE TABLE IF NOT EXISTS owner_campaigns (
  id TEXT PRIMARY KEY,
  subject_type TEXT NOT NULL CHECK(subject_type IN ('release','service')),
  subject_id TEXT NOT NULL,
  name TEXT NOT NULL,
  primary_goal TEXT NOT NULL,
  secondary_signals TEXT NOT NULL DEFAULT '[]',
  starts_at TEXT NOT NULL,
  ends_at TEXT,
  approved_plan TEXT NOT NULL DEFAULT '',
  retrospective TEXT NOT NULL DEFAULT '',
  next_lesson TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK(status IN ('draft','active','complete')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS owner_campaign_tags (
  campaign_id TEXT NOT NULL REFERENCES owner_campaigns(id),
  channel TEXT NOT NULL,
  creative TEXT NOT NULL,
  PRIMARY KEY(campaign_id,channel,creative)
);
CREATE TABLE IF NOT EXISTS owner_requests (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK(kind IN ('purchase','merchandise','service')),
  release_id TEXT,
  service_id TEXT,
  campaign_id TEXT REFERENCES owner_campaigns(id),
  name TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL,
  city_region TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL,
  details_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL CHECK(status IN ('new','reviewed','resolved','withdrawn')),
  private_note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  resolved_at TEXT,
  contact_delete_after TEXT
);
CREATE INDEX IF NOT EXISTS owner_requests_status_date ON owner_requests(status,created_at DESC);
CREATE TABLE IF NOT EXISTS owner_request_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  request_id TEXT NOT NULL REFERENCES owner_requests(id),
  action TEXT NOT NULL CHECK(action IN ('created','reviewed','resolved','reopened','withdrawn','note-updated','personal-data-deleted')),
  actor TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  occurred_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS music_playback_events (
  id TEXT PRIMARY KEY,
  release_id TEXT NOT NULL,
  recording_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  playthrough_id TEXT NOT NULL,
  sequence INTEGER NOT NULL CHECK(sequence > 0),
  medium TEXT NOT NULL CHECK(medium IN ('audio','video')),
  event TEXT NOT NULL CHECK(event IN ('start','progress','listen30','complete','replay')),
  accumulated_seconds INTEGER NOT NULL CHECK(accumulated_seconds >= 0),
  media_duration_seconds INTEGER NOT NULL CHECK(media_duration_seconds >= 0),
  campaign_id TEXT,
  channel TEXT,
  creative TEXT,
  traffic_class TEXT NOT NULL CHECK(traffic_class IN ('human','automated')),
  country TEXT NOT NULL DEFAULT '',
  region TEXT NOT NULL DEFAULT '',
  city TEXT NOT NULL DEFAULT '',
  occurred_at TEXT NOT NULL,
  UNIQUE(session_id,playthrough_id,sequence)
);
CREATE INDEX IF NOT EXISTS music_playback_events_date ON music_playback_events(occurred_at);
CREATE INDEX IF NOT EXISTS music_playback_events_campaign ON music_playback_events(campaign_id,occurred_at);
CREATE TABLE IF NOT EXISTS music_playback_daily (
  day TEXT NOT NULL,
  release_id TEXT NOT NULL,
  recording_id TEXT NOT NULL,
  medium TEXT NOT NULL CHECK(medium IN ('audio','video')),
  event TEXT NOT NULL CHECK(event IN ('start','progress','listen30','complete','replay')),
  campaign_id TEXT NOT NULL DEFAULT '',
  channel TEXT NOT NULL DEFAULT '',
  creative TEXT NOT NULL DEFAULT '',
  country TEXT NOT NULL DEFAULT '',
  region TEXT NOT NULL DEFAULT '',
  city TEXT NOT NULL DEFAULT '',
  count INTEGER NOT NULL CHECK(count > 0),
  PRIMARY KEY(day,release_id,recording_id,medium,event,campaign_id,channel,creative,country,region,city)
);
CREATE TABLE IF NOT EXISTS owner_retention_runs (
  id TEXT PRIMARY KEY,
  environment TEXT NOT NULL,
  playback_cutoff TEXT NOT NULL,
  playback_rows INTEGER NOT NULL CHECK(playback_rows >= 0),
  request_contacts INTEGER NOT NULL CHECK(request_contacts >= 0),
  completed_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS music_playback_geography_daily (
  day TEXT NOT NULL,
  release_id TEXT NOT NULL,
  recording_id TEXT NOT NULL,
  campaign_id TEXT NOT NULL DEFAULT '',
  channel TEXT NOT NULL DEFAULT '',
  creative TEXT NOT NULL DEFAULT '',
  country TEXT NOT NULL DEFAULT '',
  region TEXT NOT NULL DEFAULT '',
  city TEXT NOT NULL DEFAULT '',
  count INTEGER NOT NULL CHECK(count > 0),
  PRIMARY KEY(day,release_id,recording_id,campaign_id,channel,creative,country,region,city)
);
CREATE TRIGGER IF NOT EXISTS owner_requests_audit_personal_delete
AFTER UPDATE OF name,email,city_region,details_json,private_note ON owner_requests
WHEN NEW.name='' AND NEW.email='' AND NEW.city_region='' AND NEW.details_json='{}' AND NEW.private_note=''
  AND (OLD.name<>'' OR OLD.email<>'' OR OLD.city_region<>'' OR OLD.details_json<>'{}' OR OLD.private_note<>'')
BEGIN
  INSERT INTO owner_request_audit(request_id,action,actor,note,occurred_at)
  VALUES(NEW.id,'personal-data-deleted','retention','',NEW.updated_at);
END;

DROP TRIGGER IF EXISTS owner_requests_audit_personal_delete;
CREATE TABLE IF NOT EXISTS owner_request_audit_v2 (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  request_id TEXT NOT NULL REFERENCES owner_requests(id),
  action TEXT NOT NULL CHECK(action IN ('created','reviewed','resolved','reopened','withdrawn','note-updated','personal-data-deleted','payment-approved','booking-invoice-created','balance-invoice-created','booking-payment-updated','balance-payment-updated','booking-invoice-replaced','balance-invoice-replaced')),
  actor TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  occurred_at TEXT NOT NULL
);
INSERT INTO owner_request_audit_v2(id,request_id,action,actor,note,occurred_at)
  SELECT id,request_id,action,actor,note,occurred_at FROM owner_request_audit;
DROP TABLE owner_request_audit;
ALTER TABLE owner_request_audit_v2 RENAME TO owner_request_audit;
CREATE TRIGGER IF NOT EXISTS owner_requests_audit_personal_delete
AFTER UPDATE OF name,email,city_region,details_json,private_note ON owner_requests
WHEN NEW.name='' AND NEW.email='' AND NEW.city_region='' AND NEW.details_json='{}' AND NEW.private_note=''
  AND (OLD.name<>'' OR OLD.email<>'' OR OLD.city_region<>'' OR OLD.details_json<>'{}' OR OLD.private_note<>'')
BEGIN
  INSERT INTO owner_request_audit(request_id,action,actor,note,occurred_at)
  VALUES(NEW.id,'personal-data-deleted','retention','',NEW.updated_at);
END;

CREATE TABLE IF NOT EXISTS audio_payments (
  request_id TEXT PRIMARY KEY REFERENCES owner_requests(id),
  approved_service TEXT NOT NULL,
  total_amount_cents INTEGER NOT NULL CHECK(total_amount_cents BETWEEN 1 AND 100000000),
  currency TEXT NOT NULL DEFAULT 'usd' CHECK(currency='usd'),
  booking_amount_cents INTEGER NOT NULL CHECK(booking_amount_cents > 0),
  balance_amount_cents INTEGER NOT NULL CHECK(balance_amount_cents >= 0),
  offer_accepted_at TEXT NOT NULL,
  stripe_customer_id TEXT,
  booking_invoice_id TEXT UNIQUE,
  booking_invoice_url TEXT,
  booking_status TEXT NOT NULL DEFAULT 'not_created'
    CHECK(booking_status IN ('not_created','draft','open','paid','payment_failed','void','uncollectible')),
  booking_status_updated_at TEXT,
  booking_attempt_count INTEGER NOT NULL DEFAULT 0 CHECK(booking_attempt_count >= 0),
  balance_invoice_id TEXT UNIQUE,
  balance_invoice_url TEXT,
  balance_status TEXT NOT NULL DEFAULT 'not_created'
    CHECK(balance_status IN ('not_created','draft','open','paid','payment_failed','void','uncollectible')),
  balance_status_updated_at TEXT,
  balance_attempt_count INTEGER NOT NULL DEFAULT 0 CHECK(balance_attempt_count >= 0),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK(booking_amount_cents + balance_amount_cents = total_amount_cents)
);
CREATE TABLE IF NOT EXISTS stripe_webhook_events (
  id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  invoice_id TEXT NOT NULL,
  occurred_at TEXT NOT NULL,
  processed_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS stripe_invoice_attempts (
  invoice_id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL REFERENCES owner_requests(id),
  installment TEXT NOT NULL CHECK(installment IN ('booking','balance')),
  created_at TEXT NOT NULL,
  replaced_at TEXT
);
ALTER TABLE audio_payments ADD COLUMN external_refs_deleted_at TEXT;
ALTER TABLE audio_payments ADD COLUMN booking_recovery_event_id TEXT;
ALTER TABLE audio_payments ADD COLUMN balance_recovery_event_id TEXT;
ALTER TABLE audio_payments ADD COLUMN booking_creation_started_at TEXT;
ALTER TABLE audio_payments ADD COLUMN balance_creation_started_at TEXT;
CREATE TABLE stripe_unmatched_events (
  event_id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  invoice_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  installment TEXT NOT NULL CHECK(installment IN ('booking','balance')),
  status TEXT NOT NULL,
  occurred_at TEXT NOT NULL,
  received_at TEXT NOT NULL,
  reason TEXT NOT NULL CHECK(reason IN ('request-not-found','invoice-conflict')),
  resolved_at TEXT,
  resolution TEXT NOT NULL DEFAULT ''
);
-- A service request has one provisional project. Client access is introduced
-- separately; this migration does not expose project data to visitors.
CREATE TABLE IF NOT EXISTS audio_projects (
  request_id TEXT PRIMARY KEY REFERENCES owner_requests(id),
  stage TEXT NOT NULL DEFAULT 'files_under_review'
    CHECK(stage IN ('files_under_review','accepted','in_progress','review_ready','revision_in_progress','final_files_ready','complete')),
  original_due_at TEXT,
  current_due_at TEXT,
  completed_at TEXT,
  revoked_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audio_project_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  request_id TEXT NOT NULL REFERENCES audio_projects(request_id),
  action TEXT NOT NULL CHECK(action IN ('created','accepted','stage-changed','date-changed','revoked','completed')),
  actor TEXT NOT NULL,
  occurred_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS audio_project_audit_request ON audio_project_audit(request_id,id);

-- Existing open service requests can use the same portal when it is enabled.
INSERT INTO audio_projects(request_id,created_at,updated_at)
  SELECT id,created_at,created_at FROM owner_requests
  WHERE kind='service' AND status IN ('new','reviewed')
    AND NOT EXISTS (SELECT 1 FROM audio_projects WHERE request_id=owner_requests.id);
INSERT INTO audio_project_audit(request_id,action,actor,occurred_at)
  SELECT request_id,'created','migration',created_at FROM audio_projects
  WHERE NOT EXISTS (SELECT 1 FROM audio_project_audit WHERE request_id=audio_projects.request_id AND action='created');

-- Keeping this in the database makes request and project creation atomic for
-- both the current intake route and any future service-request entry point.
CREATE TRIGGER IF NOT EXISTS audio_project_after_service_request
AFTER INSERT ON owner_requests
WHEN NEW.kind='service'
BEGIN
  INSERT INTO audio_projects(request_id,created_at,updated_at)
    VALUES(NEW.id,NEW.created_at,NEW.created_at);
  INSERT INTO audio_project_audit(request_id,action,actor,occurred_at)
    VALUES(NEW.id,'created','system',NEW.created_at);
END;
-- Passwordless client access. Codes and sessions store hashes, never bearer
-- credentials. Both are scoped to one normalized email address.
CREATE TABLE IF NOT EXISTS audio_client_codes (
  email TEXT PRIMARY KEY,
  code_hash TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 5),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  session_token_hash TEXT
);
CREATE TABLE IF NOT EXISTS audio_client_sessions (
  token_hash TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  revoked_at TEXT
);
CREATE INDEX IF NOT EXISTS audio_client_sessions_email ON audio_client_sessions(email);
CREATE TABLE IF NOT EXISTS audio_client_access_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  request_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK(action IN ('code-issued','code-delivery-failed','signed-in','access-revoked')),
  occurred_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS audio_client_access_audit_request ON audio_client_access_audit(request_id,id);
-- Sign-in allowances counted atomically in D1, keyed by an HMAC of the scope and
-- subject. Rows live only for their five-minute window.
CREATE TABLE IF NOT EXISTS audio_client_allowances (
  key TEXT PRIMARY KEY,
  window_start TEXT NOT NULL,
  uses INTEGER NOT NULL CHECK(uses > 0)
);
CREATE INDEX IF NOT EXISTS audio_client_allowances_window ON audio_client_allowances(window_start);
-- The message row is the durable record of who said what and when. Read state
-- belongs to the recipient; messages are never edited after creation.
CREATE TABLE IF NOT EXISTS audio_project_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  request_id TEXT NOT NULL REFERENCES audio_projects(request_id),
  actor TEXT NOT NULL CHECK(actor IN ('owner','client')),
  actor_id TEXT NOT NULL,
  body TEXT NOT NULL CHECK(length(body) BETWEEN 1 AND 4000),
  created_at TEXT NOT NULL,
  read_at TEXT
);
CREATE INDEX IF NOT EXISTS audio_project_messages_request ON audio_project_messages(request_id,id);
-- Owner-authored progress and date changes form the client timeline. Email
-- delivery is tracked separately from saving the underlying project change.
CREATE TABLE IF NOT EXISTS audio_project_updates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  request_id TEXT NOT NULL REFERENCES audio_projects(request_id),
  kind TEXT NOT NULL CHECK(kind IN ('accepted','progress','work_started','date_changed')),
  body TEXT NOT NULL CHECK(length(body) BETWEEN 1 AND 1000),
  reason TEXT CHECK(reason IN ('protect_song','client_clarification','schedule_conflict')),
  previous_due_at TEXT,
  new_due_at TEXT,
  actor TEXT NOT NULL,
  created_at TEXT NOT NULL,
  notification_status TEXT NOT NULL DEFAULT 'pending'
    CHECK(notification_status IN ('pending','sending','sent','failed')),
  notification_attempted_at TEXT,
  notification_sent_at TEXT
);
CREATE INDEX IF NOT EXISTS audio_project_updates_request ON audio_project_updates(request_id,id);
-- A project exists before its email invitation is attempted. Keep delivery
-- state visible to the owner without turning an email failure into lost intake.
ALTER TABLE audio_projects ADD COLUMN invitation_status TEXT NOT NULL DEFAULT 'pending'
  CHECK(invitation_status IN ('pending','sending','sent','failed'));
ALTER TABLE audio_projects ADD COLUMN invitation_attempted_at TEXT;
ALTER TABLE audio_projects ADD COLUMN invitation_sent_at TEXT;
-- File metadata is separate from the private R2 object. Publishing controls
-- client visibility; an uploaded object alone is never a delivery.
CREATE TABLE IF NOT EXISTS audio_project_files (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL REFERENCES audio_projects(request_id),
  version TEXT NOT NULL CHECK(version IN ('review','final')),
  object_key TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL CHECK(length(display_name) BETWEEN 1 AND 160),
  media_type TEXT NOT NULL CHECK(media_type IN ('audio/mpeg','audio/wav')),
  byte_size INTEGER NOT NULL CHECK(byte_size > 0),
  downloadable INTEGER NOT NULL DEFAULT 0 CHECK(downloadable IN (0,1)),
  status TEXT NOT NULL DEFAULT 'uploaded' CHECK(status IN ('uploaded','published','revoked')),
  uploaded_at TEXT NOT NULL,
  published_at TEXT,
  expires_at TEXT,
  revoked_at TEXT
);
CREATE INDEX IF NOT EXISTS audio_project_files_request ON audio_project_files(request_id,status,version);

-- One durable first-access record per session/file/action avoids logging every
-- range request while preserving delivery evidence.
CREATE TABLE IF NOT EXISTS audio_project_file_access (
  file_id TEXT NOT NULL REFERENCES audio_project_files(id),
  session_token_hash TEXT NOT NULL,
  access_kind TEXT NOT NULL CHECK(access_kind IN ('stream','download')),
  first_at TEXT NOT NULL,
  last_at TEXT NOT NULL,
  PRIMARY KEY(file_id,session_token_hash,access_kind)
);
-- Incomplete multipart uploads are private owner work, never client deliveries.
CREATE TABLE IF NOT EXISTS audio_project_uploads (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL REFERENCES audio_projects(request_id),
  upload_id TEXT NOT NULL,
  object_key TEXT NOT NULL UNIQUE,
  version TEXT NOT NULL CHECK(version IN ('review','final')),
  display_name TEXT NOT NULL CHECK(length(display_name) BETWEEN 1 AND 160),
  media_type TEXT NOT NULL CHECK(media_type IN ('audio/mpeg','audio/wav')),
  byte_size INTEGER NOT NULL CHECK(byte_size > 0),
  state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','discarding')),
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS audio_project_uploads_request ON audio_project_uploads(request_id,created_at);
-- A publication token ties the file, project stage, and client notice to the
-- same owner action inside one D1 batch.
ALTER TABLE audio_project_files ADD COLUMN publication_id TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS audio_project_files_publication ON audio_project_files(publication_id);
ALTER TABLE audio_project_updates ADD COLUMN file_id TEXT REFERENCES audio_project_files(id);
-- A file revocation is an owner action with its own immutable token and actor.
ALTER TABLE audio_project_files ADD COLUMN revocation_id TEXT;
ALTER TABLE audio_project_files ADD COLUMN revoked_by TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS audio_project_files_revocation ON audio_project_files(revocation_id);
ALTER TABLE audio_projects ADD COLUMN access_revocation_id TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS audio_projects_access_revocation ON audio_projects(access_revocation_id);
-- Keep the project shell after its client content is removed, so payment and
-- operational history can still be reconciled without retaining private files.
ALTER TABLE audio_projects ADD COLUMN content_deleted_at TEXT;
-- Resolving an unaccepted service request means the provisional studio did not proceed.
-- Close that project's access in the same transaction as the request status change.
CREATE TRIGGER IF NOT EXISTS audio_project_close_declined_request
AFTER UPDATE OF status ON owner_requests
WHEN NEW.kind='service' AND NEW.status='resolved' AND OLD.status<>'resolved'
BEGIN
  UPDATE audio_projects SET revoked_at=NEW.updated_at,updated_at=NEW.updated_at
    WHERE request_id=NEW.id AND stage='files_under_review' AND revoked_at IS NULL;
  INSERT INTO audio_project_audit(request_id,action,actor,occurred_at)
    SELECT request_id,'revoked','request-resolution',NEW.updated_at FROM audio_projects
    WHERE request_id=NEW.id AND stage='files_under_review' AND revoked_at=NEW.updated_at AND changes()=1;
END;
-- Waveform bars measured by the owner's browser at upload. Display only; the
-- audio object stays authoritative, and a file without peaks shows a plain bar.
ALTER TABLE audio_project_files ADD COLUMN peaks TEXT CHECK(peaks IS NULL OR json_valid(peaks));
-- Names the owner updates that change the stage without their own kind, so the
-- timeline can say "Revision started" and "Project complete". Additive: kind stays.
ALTER TABLE audio_project_updates ADD COLUMN milestone TEXT CHECK(milestone IS NULL OR milestone IN ('revision_started','completed'));
-- Each note was written in one batch with its audit row, at the same instant. Label a note
-- only when that pairing is unambiguous: the only update of any kind at that instant, and
-- the only stage audit row. Starting work also writes a stage-changed row, so a note that
-- shares its instant with any other update stays unlabeled.
UPDATE audio_project_updates SET milestone='revision_started'
  WHERE milestone IS NULL AND kind='progress' AND file_id IS NULL
    AND (SELECT COUNT(*) FROM audio_project_updates u WHERE u.request_id=audio_project_updates.request_id
      AND u.created_at=audio_project_updates.created_at)=1
    AND (SELECT COUNT(*) FROM audio_project_audit a WHERE a.request_id=audio_project_updates.request_id
      AND a.occurred_at=audio_project_updates.created_at AND a.action IN ('stage-changed','completed'))=1
    AND EXISTS(SELECT 1 FROM audio_project_audit a WHERE a.request_id=audio_project_updates.request_id
      AND a.occurred_at=audio_project_updates.created_at AND a.action='stage-changed');
UPDATE audio_project_updates SET milestone='completed'
  WHERE milestone IS NULL AND kind='progress' AND file_id IS NULL
    AND (SELECT COUNT(*) FROM audio_project_updates u WHERE u.request_id=audio_project_updates.request_id
      AND u.created_at=audio_project_updates.created_at)=1
    AND (SELECT COUNT(*) FROM audio_project_audit a WHERE a.request_id=audio_project_updates.request_id
      AND a.occurred_at=audio_project_updates.created_at AND a.action IN ('stage-changed','completed'))=1
    AND EXISTS(SELECT 1 FROM audio_project_audit a WHERE a.request_id=audio_project_updates.request_id
      AND a.occurred_at=audio_project_updates.created_at AND a.action='completed');
-- A client's answer to a published review: approve the mix, request changes (while revision
-- rounds remain) or stop the project. Stored on the message that carries it, so the answer and
-- its notes stay one conversation entry. Additive: existing messages keep NULL.
ALTER TABLE audio_project_messages ADD COLUMN review_decision TEXT CHECK(review_decision IS NULL OR review_decision IN ('approved','changes','stopped'));
PRAGMA defer_foreign_keys = true;
CREATE TABLE owner_requests_0019_stash (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK(kind IN ('purchase','merchandise','service','software')),
  release_id TEXT,
  service_id TEXT,
  campaign_id TEXT REFERENCES owner_campaigns(id),
  name TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL,
  city_region TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL,
  details_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL CHECK(status IN ('new','reviewed','resolved','withdrawn')),
  private_note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  resolved_at TEXT,
  contact_delete_after TEXT
);
INSERT INTO owner_requests_0019_stash (id,kind,release_id,service_id,campaign_id,name,email,city_region,summary,details_json,status,private_note,created_at,updated_at,resolved_at,contact_delete_after) SELECT id,kind,release_id,service_id,campaign_id,name,email,city_region,summary,details_json,status,private_note,created_at,updated_at,resolved_at,contact_delete_after FROM owner_requests;
DROP TABLE owner_requests;
CREATE TABLE owner_requests (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK(kind IN ('purchase','merchandise','service','software')),
  release_id TEXT,
  service_id TEXT,
  campaign_id TEXT REFERENCES owner_campaigns(id),
  name TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL,
  city_region TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL,
  details_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL CHECK(status IN ('new','reviewed','resolved','withdrawn')),
  private_note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  resolved_at TEXT,
  contact_delete_after TEXT,
  submission_id TEXT
);
INSERT INTO owner_requests (id,kind,release_id,service_id,campaign_id,name,email,city_region,summary,details_json,status,private_note,created_at,updated_at,resolved_at,contact_delete_after) SELECT id,kind,release_id,service_id,campaign_id,name,email,city_region,summary,details_json,status,private_note,created_at,updated_at,resolved_at,contact_delete_after FROM owner_requests_0019_stash;
DROP TABLE owner_requests_0019_stash;
CREATE INDEX owner_requests_status_date ON owner_requests(status,created_at DESC);
CREATE UNIQUE INDEX owner_requests_submission_id ON owner_requests(submission_id) WHERE submission_id IS NOT NULL;
CREATE TRIGGER IF NOT EXISTS owner_requests_audit_personal_delete
AFTER UPDATE OF name,email,city_region,details_json,private_note ON owner_requests
WHEN NEW.name='' AND NEW.email='' AND NEW.city_region='' AND NEW.details_json='{}' AND NEW.private_note=''
  AND (OLD.name<>'' OR OLD.email<>'' OR OLD.city_region<>'' OR OLD.details_json<>'{}' OR OLD.private_note<>'')
BEGIN
  INSERT INTO owner_request_audit(request_id,action,actor,note,occurred_at)
  VALUES(NEW.id,'personal-data-deleted','retention','',NEW.updated_at);
END;
CREATE TRIGGER IF NOT EXISTS audio_project_after_service_request
AFTER INSERT ON owner_requests
WHEN NEW.kind='service'
BEGIN
  INSERT INTO audio_projects(request_id,created_at,updated_at)
    VALUES(NEW.id,NEW.created_at,NEW.created_at);
  INSERT INTO audio_project_audit(request_id,action,actor,occurred_at)
    VALUES(NEW.id,'created','system',NEW.created_at);
END;
CREATE TRIGGER IF NOT EXISTS audio_project_close_declined_request
AFTER UPDATE OF status ON owner_requests
WHEN NEW.kind='service' AND NEW.status='resolved' AND OLD.status<>'resolved'
BEGIN
  UPDATE audio_projects SET revoked_at=NEW.updated_at,updated_at=NEW.updated_at
    WHERE request_id=NEW.id AND stage='files_under_review' AND revoked_at IS NULL;
  INSERT INTO audio_project_audit(request_id,action,actor,occurred_at)
    SELECT request_id,'revoked','request-resolution',NEW.updated_at FROM audio_projects
    WHERE request_id=NEW.id AND stage='files_under_review' AND revoked_at=NEW.updated_at AND changes()=1;
END;
PRAGMA defer_foreign_keys = false;
DROP TRIGGER IF EXISTS owner_requests_audit_personal_delete;
CREATE TABLE IF NOT EXISTS owner_request_audit_v2 (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  request_id TEXT NOT NULL REFERENCES owner_requests(id),
  action TEXT NOT NULL CHECK(action IN ('created','reviewed','resolved','reopened','withdrawn','note-updated','personal-data-deleted','payment-approved','booking-invoice-created','balance-invoice-created','booking-payment-updated','balance-payment-updated','booking-invoice-replaced','balance-invoice-replaced','fit-reviewed','question-sent','declined','offer-draft-saved','offer-sent','offer-link-revoked')),
  actor TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  occurred_at TEXT NOT NULL
);
INSERT INTO owner_request_audit_v2(id,request_id,action,actor,note,occurred_at)
  SELECT id,request_id,action,actor,note,occurred_at FROM owner_request_audit;
DROP TABLE owner_request_audit;
ALTER TABLE owner_request_audit_v2 RENAME TO owner_request_audit;
CREATE TRIGGER IF NOT EXISTS owner_requests_audit_personal_delete
AFTER UPDATE OF name,email,city_region,details_json,private_note ON owner_requests
WHEN NEW.name='' AND NEW.email='' AND NEW.city_region='' AND NEW.details_json='{}' AND NEW.private_note=''
  AND (OLD.name<>'' OR OLD.email<>'' OR OLD.city_region<>'' OR OLD.details_json<>'{}' OR OLD.private_note<>'')
BEGIN
  INSERT INTO owner_request_audit(request_id,action,actor,note,occurred_at)
  VALUES(NEW.id,'personal-data-deleted','retention','',NEW.updated_at);
END;

CREATE TABLE software_fit_reviews (
  request_id TEXT PRIMARY KEY REFERENCES owner_requests(id),
  label TEXT NOT NULL CHECK(label IN ('potential-fit','needs-clarification','stated-mismatch')),
  note TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL
);
CREATE TABLE software_offers (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL REFERENCES owner_requests(id),
  version INTEGER NOT NULL CHECK(version > 0),
  status TEXT NOT NULL CHECK(status IN ('draft','sent','superseded','withdrawn')),
  terms_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  sent_at TEXT,
  sent_by TEXT,
  UNIQUE(request_id,version)
);
CREATE UNIQUE INDEX software_offers_one_draft ON software_offers(request_id) WHERE status='draft';
CREATE UNIQUE INDEX software_offers_one_sent ON software_offers(request_id) WHERE status='sent';
CREATE TABLE software_offer_links (
  request_id TEXT PRIMARY KEY REFERENCES owner_requests(id),
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  revoked_at TEXT
);
CREATE TABLE software_projects (
  request_id TEXT PRIMARY KEY REFERENCES owner_requests(id),
  offer_id TEXT NOT NULL REFERENCES software_offers(id),
  terms_json TEXT NOT NULL,
  payment_mode TEXT NOT NULL CHECK(payment_mode IN ('standard','invoice')),
  state TEXT NOT NULL DEFAULT 'preparing' CHECK(state IN ('preparing','building','waiting_for_input','ready_for_review','complete')),
  waiting_for TEXT NOT NULL DEFAULT '' CHECK(length(waiting_for) <= 200),
  milestone_index INTEGER NOT NULL DEFAULT 0 CHECK(milestone_index BETWEEN 0 AND 2),
  step TEXT NOT NULL DEFAULT 'direction' CHECK(step IN ('direction','build','review','handoff')),
  signatures_recorded_at TEXT NOT NULL,
  first_payment_recorded_at TEXT NOT NULL,
  started_at TEXT NOT NULL,
  started_by TEXT NOT NULL,
  next_update_on TEXT,
  invitation_status TEXT NOT NULL DEFAULT 'pending' CHECK(invitation_status IN ('pending','sending','sent','failed')),
  invitation_attempted_at TEXT,
  invitation_sent_at TEXT,
  revoked_at TEXT,
  completed_at TEXT,
  content_deleted_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE software_project_updates (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL REFERENCES software_projects(request_id),
  kind TEXT NOT NULL CHECK(kind IN ('progress','direction_review','delivery_review','handoff')),
  status TEXT NOT NULL CHECK(status IN ('draft','shared','superseded')),
  milestone_index INTEGER NOT NULL CHECK(milestone_index BETWEEN 0 AND 2),
  title TEXT NOT NULL,
  artifact_version TEXT NOT NULL DEFAULT '',
  evidence_type TEXT NOT NULL CHECK(evidence_type IN ('concept','prototype','working_preview','demonstration','investigation','handoff')),
  visual_key TEXT,
  visual_media_type TEXT CHECK(visual_media_type IS NULL OR visual_media_type IN ('image/png','image/jpeg','image/webp')),
  visual_alt TEXT NOT NULL DEFAULT '',
  preview_url TEXT,
  what_changed TEXT NOT NULL DEFAULT '',
  checks_limitations TEXT NOT NULL DEFAULT '',
  next_step TEXT NOT NULL DEFAULT '',
  client_request TEXT NOT NULL DEFAULT '',
  criteria_json TEXT NOT NULL DEFAULT '[]',
  links_json TEXT NOT NULL DEFAULT '[]',
  review_window_days INTEGER CHECK(review_window_days IS NULL OR review_window_days BETWEEN 5 AND 30),
  next_update_on TEXT,
  email_client INTEGER NOT NULL DEFAULT 0 CHECK(email_client IN (0,1)),
  notification_status TEXT NOT NULL DEFAULT 'not_requested' CHECK(notification_status IN ('not_requested','pending','sending','sent','failed')),
  notification_attempted_at TEXT,
  notification_sent_at TEXT,
  shared_at TEXT,
  shared_by TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX software_project_updates_one_draft ON software_project_updates(request_id) WHERE status='draft';
CREATE INDEX software_project_updates_shared ON software_project_updates(request_id,shared_at);
CREATE TABLE software_project_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  request_id TEXT NOT NULL REFERENCES software_projects(request_id),
  actor TEXT NOT NULL CHECK(actor IN ('owner','client')),
  actor_id TEXT NOT NULL,
  body TEXT NOT NULL CHECK(length(body) BETWEEN 1 AND 4000),
  update_id TEXT REFERENCES software_project_updates(id),
  decision TEXT CHECK(decision IS NULL OR decision IN ('direction_confirmed','milestone_accepted','changes_requested')),
  created_at TEXT NOT NULL,
  read_at TEXT
);
CREATE INDEX software_project_messages_request ON software_project_messages(request_id,id);
CREATE UNIQUE INDEX software_project_messages_one_decision ON software_project_messages(update_id) WHERE decision IS NOT NULL;
CREATE TABLE software_project_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  request_id TEXT NOT NULL REFERENCES software_projects(request_id),
  action TEXT NOT NULL CHECK(action IN ('started','state-changed','update-draft-saved','update-shared','update-withdrawn','visual-replaced','decision-recorded','milestone-paid','handoff-shared','access-revoked','completed','content-deleted')),
  note TEXT NOT NULL DEFAULT '' CHECK(length(note) <= 200),
  actor TEXT NOT NULL,
  occurred_at TEXT NOT NULL
);
CREATE INDEX software_project_audit_request ON software_project_audit(request_id,id);
CREATE TABLE software_milestone_payments (
  request_id TEXT NOT NULL REFERENCES software_projects(request_id),
  milestone_index INTEGER NOT NULL CHECK(milestone_index BETWEEN 0 AND 2),
  paid_recorded_at TEXT NOT NULL,
  recorded_by TEXT NOT NULL,
  PRIMARY KEY(request_id,milestone_index)
);
CREATE TABLE software_invoices (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL REFERENCES owner_requests(id),
  offer_id TEXT NOT NULL REFERENCES software_offers(id),
  due_at TEXT,
  refunded_at TEXT,
  creation_started_at TEXT,
  external_refs_deleted_at TEXT,
  retention_fenced_at TEXT,
  milestone_index INTEGER NOT NULL CHECK(milestone_index BETWEEN 0 AND 2),
  kind TEXT NOT NULL CHECK(kind IN ('deposit','balance','milestone')),
  amount_cents INTEGER NOT NULL CHECK(amount_cents > 0),
  days_until_due INTEGER NOT NULL CHECK(days_until_due IN (7,15,30)),
  allow_card INTEGER NOT NULL DEFAULT 0 CHECK(allow_card IN (0,1)),
  attempt INTEGER NOT NULL DEFAULT 0 CHECK(attempt >= 0),
  stripe_customer_id TEXT,
  stripe_invoice_id TEXT UNIQUE,
  hosted_invoice_url TEXT,
  status TEXT NOT NULL DEFAULT 'creating' CHECK(status IN ('creating','open','paid','payment_failed','void','uncollectible')),
  status_updated_at TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX software_invoices_one_active ON software_invoices(request_id,offer_id,milestone_index,kind)
  WHERE status IN ('creating','open','payment_failed','uncollectible');
CREATE INDEX software_invoices_request ON software_invoices(request_id);
-- stripe_webhook_events has no audio foreign key or installment constraint; reuse it.
CREATE TABLE software_stripe_unmatched_events (
  event_id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  invoice_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  status TEXT NOT NULL,
  occurred_at TEXT NOT NULL,
  received_at TEXT NOT NULL,
  resolved_at TEXT
);
CREATE TABLE software_project_audit_0022 (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  request_id TEXT NOT NULL REFERENCES owner_requests(id),
  action TEXT NOT NULL CHECK(action IN ('started','state-changed','update-draft-saved','update-shared','update-withdrawn','visual-replaced','decision-recorded','milestone-paid','deposit-paid','handoff-shared','access-revoked','completed','content-deleted','invoice-created','invoice-status-updated','invoice-replaced')),
  note TEXT NOT NULL DEFAULT '' CHECK(length(note) <= 200),
  actor TEXT NOT NULL,
  occurred_at TEXT NOT NULL
);
INSERT INTO software_project_audit_0022(id,request_id,action,note,actor,occurred_at)
  SELECT id,request_id,action,note,actor,occurred_at FROM software_project_audit;
DROP TABLE software_project_audit;
ALTER TABLE software_project_audit_0022 RENAME TO software_project_audit;
CREATE INDEX software_project_audit_request ON software_project_audit(request_id,id);

CREATE TABLE software_milestone_deposits (
  request_id TEXT NOT NULL REFERENCES software_projects(request_id),
  milestone_index INTEGER NOT NULL CHECK(milestone_index BETWEEN 0 AND 2),
  paid_recorded_at TEXT NOT NULL,
  recorded_by TEXT NOT NULL,
  PRIMARY KEY (request_id,milestone_index)
);
CREATE TABLE software_signing_settings (id INTEGER PRIMARY KEY CHECK(id=1), software_signing_enabled INTEGER NOT NULL DEFAULT 0 CHECK(software_signing_enabled IN (0,1)), updated_at TEXT NOT NULL, updated_by TEXT NOT NULL);
INSERT INTO software_signing_settings VALUES(1,0,strftime('%Y-%m-%dT%H:%M:%fZ','now'),'migration');
CREATE TABLE software_contractor_config (version INTEGER PRIMARY KEY CHECK(version>0), values_json TEXT NOT NULL CHECK(json_valid(values_json)), created_at TEXT NOT NULL, created_by TEXT NOT NULL);
CREATE TABLE software_agreement_templates (id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('msa','sow')), version INTEGER NOT NULL CHECK(version>0), text TEXT NOT NULL CHECK(length(CAST(text AS BLOB))<=102400), sha256 TEXT NOT NULL CHECK(length(sha256)=64), field_schema_version INTEGER NOT NULL DEFAULT 1 CHECK(field_schema_version=1), published_at TEXT NOT NULL, published_by TEXT NOT NULL, UNIQUE(kind,version));
ALTER TABLE software_offers ADD COLUMN agreement_details_json TEXT;
ALTER TABLE software_offers ADD COLUMN msa_template_id TEXT REFERENCES software_agreement_templates(id);
ALTER TABLE software_offers ADD COLUMN sow_template_id TEXT REFERENCES software_agreement_templates(id);
ALTER TABLE software_offers ADD COLUMN contractor_snapshot_json TEXT;
ALTER TABLE software_offers ADD COLUMN recipient_email_snapshot TEXT;
ALTER TABLE software_offers ADD COLUMN reused_msa_id TEXT REFERENCES software_agreements(id);
CREATE TABLE software_agreement_clients (id TEXT PRIMARY KEY, recipient_email TEXT NOT NULL, legal_name TEXT NOT NULL, legal_name_key TEXT NOT NULL, entity_type TEXT NOT NULL, jurisdiction TEXT NOT NULL, business_address TEXT NOT NULL, notice_email TEXT NOT NULL, created_at TEXT NOT NULL, UNIQUE(recipient_email,legal_name_key,entity_type,jurisdiction));
CREATE TABLE software_agreements (id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('msa','sow')), offer_id TEXT REFERENCES software_offers(id), request_id TEXT NOT NULL, client_id TEXT NOT NULL REFERENCES software_agreement_clients(id), template_id TEXT NOT NULL REFERENCES software_agreement_templates(id), msa_id TEXT REFERENCES software_agreements(id), sow_number TEXT, status TEXT NOT NULL CHECK(status IN ('review','client_signed','executed','abandoned')), canonical_text TEXT NOT NULL CHECK(length(CAST(canonical_text AS BLOB))<=262144), text_sha256 TEXT NOT NULL CHECK(length(text_sha256)=64), render_version INTEGER NOT NULL DEFAULT 1 CHECK(render_version=1), values_json TEXT NOT NULL CHECK(json_valid(values_json)), attachment_manifest_json TEXT NOT NULL DEFAULT '[]', created_at TEXT NOT NULL, client_signed_at TEXT, executed_at TEXT, effective_on TEXT NOT NULL, ended_at TEXT, retain_until TEXT, legal_hold INTEGER NOT NULL DEFAULT 0 CHECK(legal_hold IN (0,1)), terminated_at TEXT, abandoned_at TEXT, abandoned_reason TEXT, review_session_hash TEXT NOT NULL);
CREATE UNIQUE INDEX software_agreements_sow_offer ON software_agreements(offer_id) WHERE kind='sow' AND status<>'abandoned';
CREATE UNIQUE INDEX software_agreements_pending_msa ON software_agreements(client_id,template_id) WHERE kind='msa' AND status IN ('review','client_signed');
CREATE TABLE software_agreement_signatures (id TEXT PRIMARY KEY, agreement_id TEXT NOT NULL REFERENCES software_agreements(id), party TEXT NOT NULL CHECK(party IN ('client','contractor')), typed_name TEXT NOT NULL, title TEXT NOT NULL, consent_text TEXT NOT NULL, consent_version TEXT NOT NULL, consent_at TEXT NOT NULL, signed_at TEXT NOT NULL, document_sha256 TEXT NOT NULL, session_token_hash TEXT, owner_subject TEXT, verified_email TEXT NOT NULL, verified_at TEXT NOT NULL, verification_method TEXT NOT NULL, intent_text TEXT NOT NULL, document_list_json TEXT NOT NULL, receipt_id TEXT NOT NULL, ip_address TEXT NOT NULL, user_agent TEXT NOT NULL, UNIQUE(agreement_id,party));
CREATE TABLE software_agreement_links (id TEXT PRIMARY KEY, purpose TEXT NOT NULL CHECK(purpose IN ('agreement','archive')), offer_id TEXT REFERENCES software_offers(id), link_hash TEXT, recipient_email TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, issued_at TEXT NOT NULL, expires_at TEXT NOT NULL, used_at TEXT);
CREATE INDEX software_agreement_links_scope ON software_agreement_links(purpose,recipient_email,offer_id,issued_at);
CREATE TABLE software_agreement_sessions (token_hash TEXT PRIMARY KEY, purpose TEXT NOT NULL CHECK(purpose IN ('agreement','archive')), offer_id TEXT REFERENCES software_offers(id), link_hash TEXT, recipient_email TEXT NOT NULL, link_id TEXT NOT NULL REFERENCES software_agreement_links(id), verified_at TEXT NOT NULL, expires_at TEXT NOT NULL, revoked_at TEXT, csrf_nonce TEXT NOT NULL);
CREATE TABLE software_agreement_artifacts (agreement_id TEXT PRIMARY KEY REFERENCES software_agreements(id), status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','rendering','ready','failed')), attempt_id TEXT, attempted_at TEXT, pdf_key TEXT, pdf_sha256 TEXT, certificate_key TEXT, certificate_sha256 TEXT, manifest_json TEXT, bytes INTEGER, renderer_version TEXT, error_code TEXT CHECK(error_code IS NULL OR error_code IN ('render','storage','readback')), ready_at TEXT);
CREATE TABLE software_agreement_deliveries (agreement_id TEXT NOT NULL REFERENCES software_agreements(id), recipient_role TEXT NOT NULL CHECK(recipient_role IN ('client','contractor')), email TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','sending','sent','failed')), attempt_id TEXT, attempted_at TEXT, sent_at TEXT, alternate_delivered_at TEXT, alternate_method TEXT, PRIMARY KEY(agreement_id,recipient_role));
CREATE TABLE software_agreement_events (id TEXT PRIMARY KEY, agreement_id TEXT REFERENCES software_agreements(id), offer_id TEXT, action TEXT NOT NULL CHECK(action IN ('template-published','link-issued','link-rejected','verified','reviewed','client-signed','countersigned','abandoned','artifact-ready','delivery-failed','copy-delivered','hold-changed','retention-deleted','external-signature-recorded')), actor TEXT NOT NULL, occurred_at TEXT NOT NULL, reason TEXT);
ALTER TABLE software_projects ADD COLUMN agreement_id TEXT REFERENCES software_agreements(id);
ALTER TABLE software_projects ADD COLUMN signature_source TEXT CHECK(signature_source IN ('website','external'));
ALTER TABLE software_projects ADD COLUMN external_signature_details_json TEXT;
CREATE TRIGGER software_agreement_templates_immutable BEFORE UPDATE ON software_agreement_templates BEGIN SELECT RAISE(ABORT,'Immutable template'); END;
CREATE TRIGGER software_contractor_config_immutable BEFORE UPDATE ON software_contractor_config BEGIN SELECT RAISE(ABORT,'Immutable config'); END;
CREATE TRIGGER software_agreement_signatures_immutable BEFORE UPDATE ON software_agreement_signatures BEGIN SELECT RAISE(ABORT,'Immutable signature'); END;
CREATE TRIGGER software_agreements_signed_immutable BEFORE UPDATE OF canonical_text,text_sha256,values_json,template_id,client_id,attachment_manifest_json,effective_on,offer_id,msa_id ON software_agreements WHEN OLD.status<>'review' BEGIN SELECT RAISE(ABORT,'Immutable signed agreement'); END;
CREATE TABLE software_agreement_attachments (id TEXT PRIMARY KEY, request_id TEXT NOT NULL REFERENCES owner_requests(id), filename TEXT NOT NULL, version TEXT NOT NULL, document_date TEXT NOT NULL, object_key TEXT NOT NULL UNIQUE, sha256 TEXT NOT NULL CHECK(length(sha256)=64 AND sha256 NOT GLOB '*[^a-f0-9]*'), bytes INTEGER NOT NULL CHECK(bytes>0 AND bytes<=10485760), created_at TEXT NOT NULL, created_by TEXT NOT NULL);
CREATE TRIGGER software_agreement_clients_immutable BEFORE UPDATE ON software_agreement_clients BEGIN SELECT RAISE(ABORT,'Immutable identity'); END;
ALTER TABLE software_agreements ADD COLUMN archive_closed_at TEXT;
CREATE TABLE software_agreement_retention_receipts (id TEXT PRIMARY KEY, agreement_id TEXT NOT NULL, text_sha256 TEXT NOT NULL, deleted_at TEXT NOT NULL, manifest_sha256 TEXT NOT NULL);
CREATE TRIGGER software_agreement_cleanup_lock BEFORE UPDATE OF ended_at,retain_until,legal_hold,terminated_at ON software_agreements WHEN OLD.archive_closed_at IS NOT NULL BEGIN SELECT RAISE(ABORT,'Archive cleanup is reserved'); END;
ALTER TABLE software_projects ADD COLUMN start_details_json TEXT;
CREATE TABLE software_agreement_notices (id TEXT PRIMARY KEY, agreement_id TEXT NOT NULL REFERENCES software_agreements(id), client_id TEXT NOT NULL REFERENCES software_agreement_clients(id), business_address TEXT NOT NULL, notice_email TEXT NOT NULL, recorded_at TEXT NOT NULL, UNIQUE(agreement_id));
CREATE TRIGGER software_agreement_notices_immutable BEFORE UPDATE ON software_agreement_notices BEGIN SELECT RAISE(ABORT,'Immutable notice'); END;
CREATE TABLE software_agreement_notifications (agreement_id TEXT NOT NULL REFERENCES software_agreements(id), kind TEXT NOT NULL CHECK(kind IN ('signature-receipt','countersign-notice')), email TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','sending','sent','failed')), attempt_id TEXT, attempted_at TEXT, sent_at TEXT, PRIMARY KEY(agreement_id,kind));

CREATE TABLE software_agreement_drafts (offer_id TEXT NOT NULL REFERENCES software_offers(id), recipient_email TEXT NOT NULL, values_json TEXT NOT NULL CHECK(json_valid(values_json)), updated_at TEXT NOT NULL, PRIMARY KEY(offer_id,recipient_email));
-- Snapshot the planned items included in each delivery and preserve the full
-- milestone acceptance model. Long review periods from executed agreements
-- live in a separate additive column so the original 5–30-day constraint
-- remains unchanged for older databases and rows.
ALTER TABLE software_project_updates ADD COLUMN delivered_deliverables_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE software_project_updates ADD COLUMN review_window_days_extended INTEGER
  CHECK(review_window_days_extended IS NULL OR review_window_days_extended BETWEEN 31 AND 365);
CREATE TABLE brief_suggestion_budget (
  day TEXT NOT NULL,
  scope TEXT NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (day, scope)
);
ALTER TABLE software_agreement_templates ADD COLUMN version_label TEXT;
ALTER TABLE software_agreement_templates ADD COLUMN source_revision TEXT;
CREATE UNIQUE INDEX software_agreement_templates_label ON software_agreement_templates(kind,version_label) WHERE version_label IS NOT NULL;
-- Sign-in codes belong to the browser that asked for them. Each code is one row,
-- keyed by a hash of a random value kept in that browser's pending sign-in cookie
-- AND the address, so several people asking for the same address no longer share
-- or replace one row, and a browser holds at most one row per address under its
-- value: a request for one address reads, writes and deletes only that address's
-- rows. The code's hash covers the cookie value. Attempts are counted per row.
--
-- This adds a table and leaves audio_client_codes alone, so the code running before
-- this deploy keeps working against it until the new code is live. Codes pending at
-- the deploy stop working; the client asks for a new one (they expire in 10 minutes).
-- audio_client_codes is dropped by a later migration, after the deploy.
CREATE TABLE IF NOT EXISTS audio_client_signin_codes (
  nonce_hash TEXT NOT NULL,
  email TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 5),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  session_token_hash TEXT,
  PRIMARY KEY (nonce_hash, email)
);
CREATE INDEX IF NOT EXISTS audio_client_signin_codes_email ON audio_client_signin_codes(email, expires_at);
-- The pixel size of a project update's image, stored when the owner uploads it so the
-- page can reserve the space before the image loads. Both columns are NULL for an image
-- uploaded before this migration, and for one whose size could not be read with
-- certainty (for example a rotated photo); such an image renders with no width or
-- height, as before. A new upload writes both columns together with the new image.
--
-- This only adds two nullable columns, so the code running before this deploy keeps
-- working against it. Apply it before deploying the code that reads them.
ALTER TABLE software_project_updates ADD COLUMN visual_width INTEGER;
ALTER TABLE software_project_updates ADD COLUMN visual_height INTEGER;
CREATE TABLE IF NOT EXISTS owner_pricing (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  version INTEGER NOT NULL CHECK (version >= 1),
  record_json TEXT NOT NULL CHECK (json_valid(record_json)),
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS owner_market_refresh_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  asked_at TEXT,
  last_run_json TEXT CHECK (last_run_json IS NULL OR json_valid(last_run_json))
);

CREATE TABLE IF NOT EXISTS owner_market_proposals (
  id TEXT PRIMARY KEY,
  proposal_json TEXT NOT NULL CHECK (json_valid(proposal_json)),
  created_at TEXT NOT NULL
);
