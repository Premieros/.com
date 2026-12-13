-- Recover Premier fixed-time business-day state stuck on a sealed date.
-- Review-only until approved; this replaces the worker without scheduling it
-- or applying a data fix. The Premier cutoff shift policy stays intact.
DO $guard$
DECLARE
  v_worker regprocedure:=to_regprocedure('private.run_due_business_day_closes()');
BEGIN
  IF v_worker IS NULL THEN
    RAISE EXCEPTION 'PREMIER_DAY_CLOSE_PREDECESSOR_MISSING';
  END IF;
  IF position('close_shift_at_business_day_cutoff' IN pg_get_functiondef(v_worker))=0
     OR position('o.is_active' IN pg_get_functiondef(v_worker))=0 THEN
    RAISE EXCEPTION 'PREMIER_DAY_CLOSE_PREDECESSOR_MISMATCH';
  END IF;
END
$guard$;

CREATE OR REPLACE FUNCTION private.run_due_business_day_closes()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private', 'pg_temp'
AS $function$
DECLARE
  v_branch record;
  v_state jsonb;
  v_state_date date;
  v_last_close date;
  v_candidate date;
  v_cutoff timestamptz;
  v_report jsonb;
  v_existing_status text;
  v_branch_closed jsonb;
  v_close_id uuid;
  v_closed_count integer := 0;
  v_errors jsonb := '[]'::jsonb;
  v_closed jsonb := '[]'::jsonb;
BEGIN
  FOR v_branch IN
    SELECT b.id AS branch_id
    FROM public.branches b
    JOIN public.organizations o ON o.id=b.organization_id
    JOIN public.branch_settings bs ON bs.branch_id=b.id
    WHERE b.is_active=true
      AND o.is_active=true
      AND COALESCE(bs.business_day_mode,'fixed_time')='fixed_time'
    ORDER BY b.id
  LOOP
    v_branch_closed:='[]'::jsonb;
    BEGIN
      PERFORM pg_advisory_xact_lock(hashtextextended('auto_business_day_close:'||v_branch.branch_id::text,0));

      v_state:=public._ensure_business_day_state(v_branch.branch_id);
      v_state_date:=NULLIF(v_state->>'business_date','')::date;

      SELECT max(dc.business_date)
      INTO v_last_close
      FROM public.daily_closes dc
      WHERE dc.branch_id=v_branch.branch_id
        AND dc.status='closed';

      -- A legacy close can leave the live state on a date already recorded.
      -- Start no later than the live date so the cutoff check can recover it.
      v_candidate:=LEAST(COALESCE(v_last_close+1,v_state_date),v_state_date);

      WHILE v_candidate IS NOT NULL
        AND v_state_date IS NOT NULL
        AND v_candidate<=v_state_date
      LOOP
        v_cutoff:=private.business_day_fixed_cutoff(v_branch.branch_id,v_candidate);
        EXIT WHEN v_cutoff IS NULL OR now()<v_cutoff;

        SELECT dc.status INTO v_existing_status
        FROM public.daily_closes dc
        WHERE dc.branch_id=v_branch.branch_id AND dc.business_date=v_candidate;

        IF FOUND THEN
          IF v_state_date=v_candidate AND v_existing_status='closed' THEN
            -- The immutable snapshot stays untouched; only its stale live
            -- pointer moves, at this date's actual cutoff. No shift handoff.
            UPDATE public.business_day_state
            SET business_date=v_candidate+1,
                started_at=v_cutoff,
                updated_at=now()
            WHERE branch_id=v_branch.branch_id;
            v_state_date:=v_candidate+1;
          END IF;
          v_candidate:=v_candidate+1;
          CONTINUE;
        END IF;

        -- When closing the currently active state, advance it first at the exact
        -- configured cutoff. The function call is transactional; any later error
        -- rolls the state change back with the snapshot insert.
        IF v_state_date=v_candidate THEN
          -- Do not skip future pre-existing snapshots: each subsequent
          -- date must pass its own cutoff before the live pointer advances.
          UPDATE public.business_day_state
          SET business_date=v_candidate+1,
              started_at=v_cutoff,
              updated_at=now()
          WHERE branch_id=v_branch.branch_id;

          v_state_date:=v_candidate+1;
        END IF;

        -- The shift and day-close snapshot are committed together, or both roll back.
        -- Manual-close configuration blocks day-close when an eligible shift is still open.
        IF EXISTS(
          SELECT 1 FROM public.shifts s
          WHERE s.branch_id=v_branch.branch_id AND s.status='open'
            AND s.opened_at<v_cutoff
        ) THEN
          IF NOT COALESCE((
            SELECT bs.auto_close_shift_at_day_end
            FROM public.branch_settings bs WHERE bs.branch_id=v_branch.branch_id
          ),false) THEN
            RAISE EXCEPTION 'SHIFT_CLOSE_REQUIRED_BY_BRANCH_SETTINGS';
          END IF;
          PERFORM private.close_shift_at_business_day_cutoff(v_branch.branch_id,v_cutoff);
        END IF;

        v_report:=private.normalize_day_close_cash(
          public._build_day_closing_report(v_branch.branch_id,v_candidate),
          v_branch.branch_id
        );

        INSERT INTO public.daily_closes(
          branch_id,
          business_date,
          status,
          closed_at,
          closed_by,
          report_snapshot
        )
        VALUES(
          v_branch.branch_id,
          v_candidate,
          'closed',
          v_cutoff,
          NULL,
          v_report
        )
        ON CONFLICT DO NOTHING
        RETURNING id INTO v_close_id;

        IF v_close_id IS NOT NULL THEN
          v_branch_closed:=v_branch_closed || jsonb_build_array(jsonb_build_object(
            'branch_id',v_branch.branch_id,
            'business_date',v_candidate,
            'closed_at',v_cutoff,
            'daily_close_id',v_close_id
          ));
        END IF;

        v_close_id:=NULL;
        v_candidate:=v_candidate+1;
      END LOOP;
      -- Report only durable snapshots; a failure rolls back the whole branch.
      v_closed_count:=v_closed_count+jsonb_array_length(v_branch_closed);
      v_closed:=v_closed || v_branch_closed;
    EXCEPTION WHEN OTHERS THEN
      v_errors:=v_errors || jsonb_build_array(jsonb_build_object(
        'branch_id',v_branch.branch_id,
        'error',SQLERRM,
        'sqlstate',SQLSTATE
      ));
    END;
  END LOOP;

  RETURN jsonb_build_object(
    'success',jsonb_array_length(v_errors)=0,
    'closed_count',v_closed_count,
    'closed',v_closed,
    'errors',v_errors,
    'checked_at',now()
  );
END;
$function$;
