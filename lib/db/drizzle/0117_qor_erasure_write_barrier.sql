-- Apply after 0116 and the shared erasure-barrier prerequisite.
-- Additive: retain QOR replay fences, permit only exact terminal scrubbing.
BEGIN;
CREATE OR REPLACE FUNCTION public.lexy_erasure_write_barrier()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE subject text; parent_ref text; prior jsonb; current_row jsonb; affected bigint;
BEGIN
  current_row := to_jsonb(NEW);
  IF TG_OP='UPDATE' THEN prior:=to_jsonb(OLD); END IF;
  IF TG_TABLE_NAME='qor_interview_requests' THEN
    -- Retain immutable replay fences. Neither relinking nor an erasure scrub
    -- may change the employer, request identity or retry hashes.
    IF TG_OP='UPDATE' AND
      (current_row->'id',current_row->'tenant_id',current_row->'idempotency_hash',
       current_row->'application_hash',current_row->'payload_hash') IS DISTINCT FROM
      (prior->'id',prior->'tenant_id',prior->'idempotency_hash',
       prior->'application_hash',prior->'payload_hash') THEN
      RAISE EXCEPTION 'candidate_erased' USING ERRCODE='P0001';
    END IF;
    IF TG_OP='UPDATE' AND prior->>'erased_at' IS NOT NULL THEN
      IF current_row=prior THEN RETURN NEW; END IF;
      RAISE EXCEPTION 'candidate_erased' USING ERRCODE='P0001';
    END IF;
    IF current_row->>'erased_at' IS NOT NULL THEN
      -- Exact terminal projection: every other column must be NULL. Comparing
      -- the whole row also fails closed if future private columns are added.
      IF TG_OP='UPDATE' AND jsonb_strip_nulls(current_row)=jsonb_build_object(
        'id',prior->'id','tenant_id',prior->'tenant_id',
        'idempotency_hash',prior->'idempotency_hash',
        'application_hash',prior->'application_hash','payload_hash',prior->'payload_hash',
        'erased_at',current_row->'erased_at','report_version',0) THEN RETURN NEW; END IF;
      RAISE EXCEPTION 'candidate_erased' USING ERRCODE='P0001';
    END IF;
  END IF;
  IF TG_TABLE_NAME='candidates' THEN
    -- Authorised erasure's first anonymising UPDATE is permitted. No later
    -- update may clear its marker or rehydrate its fields.
    IF TG_OP='UPDATE' AND OLD.data_erased_at IS NULL AND NEW.data_erased_at IS NOT NULL THEN
      RETURN NEW;
    END IF;
    -- Account closure may unlink an already-erased historical profile.
    IF TG_OP='UPDATE' AND NEW.user_id IS NULL AND
       (current_row-'user_id'-'updated_at')=(prior-'user_id'-'updated_at') THEN RETURN NEW; END IF;
    PERFORM public.lexy_assert_candidate_active(NEW.id);
  ELSIF TG_TABLE_NAME='ai_jobs' THEN
    -- A terminal privacy discard retains IDs only, never the old result.
    IF NEW.status='failed' AND NEW.last_error='candidate_erased' AND NEW.result IS NULL
      AND (NEW.payload - 'candidateId')='{}'::jsonb THEN RETURN NEW; END IF;
    IF public.lexy_erasure_job_blocked(NEW.payload,NEW.interview_session_id) THEN
      RAISE EXCEPTION 'candidate_erased' USING ERRCODE='P0001';
    END IF;
    subject:=NULLIF(NEW.payload->>'candidateId','');
    PERFORM public.lexy_assert_candidate_active(subject);
    parent_ref:=COALESCE(NEW.interview_session_id,NULLIF(NEW.payload->>'sessionId',''));
    IF parent_ref IS NOT NULL THEN
      SELECT candidate_id INTO subject FROM public.interview_sessions WHERE id=parent_ref FOR SHARE;
      IF NOT FOUND THEN RAISE EXCEPTION 'candidate_erased' USING ERRCODE='P0001'; END IF;
      PERFORM public.lexy_assert_candidate_active(subject);
    END IF;
  ELSE
    IF TG_TABLE_NAME='sourced_candidates' THEN
      PERFORM public.lexy_assert_candidate_active(NEW.id);
    END IF;
    subject:=current_row->>TG_ARGV[0];
    IF TG_NARGS>1 THEN
      parent_ref:=subject;
      IF parent_ref IS NULL THEN RETURN NEW; END IF;
      EXECUTE format('SELECT candidate_id FROM public.%I WHERE id=$1 FOR SHARE', TG_ARGV[1])
        INTO subject USING parent_ref;
      GET DIAGNOSTICS affected=ROW_COUNT;
      IF affected=0 THEN RAISE EXCEPTION 'candidate_erased' USING ERRCODE='P0001'; END IF;
    END IF;
    -- Retained applications can record the narrowly scoped withdrawal audit,
    -- but cannot receive new scores, notes, assessments or restored stages.
    IF TG_TABLE_NAME='applications' AND TG_OP='UPDATE'
      AND current_row->>'final_decision'='candidate_withdrawn'
      AND (current_row->>'stage'=prior->>'stage' OR current_row->>'stage' IN ('rejected','withdrawn'))
      AND (current_row - ARRAY['final_decision','final_decision_by','final_decision_at',
        'final_decision_attestation','stage','updated_at'])
       = (prior - ARRAY['final_decision','final_decision_by','final_decision_at',
        'final_decision_attestation','stage','updated_at']) THEN RETURN NEW; END IF;
    PERFORM public.lexy_assert_candidate_active(subject);
    IF TG_OP='UPDATE' AND TG_NARGS=1 THEN
      PERFORM public.lexy_assert_candidate_active(prior->>TG_ARGV[0]);
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER lexy_erasure_write_barrier
BEFORE INSERT OR UPDATE ON public.qor_interview_requests
FOR EACH ROW EXECUTE FUNCTION public.lexy_erasure_write_barrier('candidate_id');
COMMIT;
