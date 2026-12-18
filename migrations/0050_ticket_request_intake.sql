-- NC-01. Keep the requester's original report separate from formal triage.
-- Existing tickets retain NULL. There is no historical backfill.
ALTER TABLE organization_tickets ADD COLUMN
  request_intake_json TEXT CHECK (
    request_intake_json IS NULL OR CASE
      WHEN typeof(request_intake_json) <> 'text' OR length(request_intake_json) > 32768
        OR NOT json_valid(request_intake_json) THEN 0
      ELSE coalesce(
        json_type(request_intake_json) = 'object'
        AND json_type(request_intake_json, '$.version') = 'integer'
        AND json_extract(request_intake_json, '$.version') = 1
        AND json_extract(request_intake_json, '$.source') = 'requester'
        AND json_extract(request_intake_json, '$.demandNature') IN
          ('question_request', 'incident', 'defect', 'improvement_change', 'recurring_problem')
        AND json_extract(request_intake_json, '$.impact') IN ('individual', 'team', 'organization')
        AND json_extract(request_intake_json, '$.category') IN ('map', 'database', 'permission', 'export', 'support', 'other')
        AND json_extract(request_intake_json, '$.priority') IN ('low', 'normal', 'high')
        AND json_type(request_intake_json, '$.expectedResult') = 'text'
        AND length(json_extract(request_intake_json, '$.expectedResult')) <= 2000
        AND length(trim(json_extract(request_intake_json, '$.expectedResult'), char(9,10,11,12,13,32,160))) > 0
        AND json_type(request_intake_json, '$.priorityReason') = 'text'
        AND length(json_extract(request_intake_json, '$.priorityReason')) <= 1000
        AND (json_extract(request_intake_json, '$.priority') = 'normal'
          OR length(trim(json_extract(request_intake_json, '$.priorityReason'), char(9,10,11,12,13,32,160))) > 0),
        0)
    END
  );

CREATE TRIGGER trg_ticket_request_intake_immutable
BEFORE UPDATE OF request_intake_json ON organization_tickets
WHEN NEW.request_intake_json IS NOT OLD.request_intake_json
BEGIN
  SELECT RAISE(ABORT, 'TICKET_REQUEST_INTAKE_IMMUTABLE');
END;
