import importlib
import math

import pytest


def module():
    try:
        return importlib.import_module("prompt_turnguard.turnguard_policy")
    except ModuleNotFoundError:
        pytest.fail("final recovery policy is not implemented")


def eligible():
    return {
        "activity_owned": True,
        "session_owned": True,
        "handle_owned": True,
        "pause_owned": True,
        "output_owned": True,
        "final_version_current": True,
        "speech_epoch_current": True,
        "user_silent": True,
        "genuine_final": True,
        "final_provenance": "native_final_callback",
        "nonempty_final": True,
        "canonical_eot_matches": True,
        "interruptible": True,
        "done": False,
        "interrupted": False,
        "can_pause": True,
        "shutting_down": False,
        "handoff": False,
        "boundary_at": 10.0,
        "deadline_at": 10.75,
        "final_text": "Yes, and one more thing.",
        "eot_text": "Yes, and one more thing.",
        "final_version": 4,
        "speech_epoch": 2,
    }


def confident_score(**changes):
    value = {
        "status": "OK",
        "final_version": 4,
        "final_text": "Yes, and one more thing.",
        "top_action": "continue_speaking",
        "unique_top": True,
        "probabilities": {
            "start_speaking": 0.05,
            "continue_listening": 0.05,
            "start_listening": 0.10,
            "continue_speaking": 0.80,
        },
    }
    value.update(changes)
    return value


def test_exact_threshold_and_deadline_accept_only_full_owned_evidence():
    policy = module()
    result = policy.decide(eligible(), confident_score(), now=10.75)
    assert result == {"accept": True, "reason": "semantic_continue_speaking"}
    assert policy.GRACE_SECONDS == 0.750 and policy.THRESHOLD == 0.80


@pytest.mark.parametrize(
    ("field", "value", "reason"),
    [
        ("activity_owned", False, "ownership_invalid"),
        ("session_owned", False, "ownership_invalid"),
        ("handle_owned", False, "ownership_invalid"),
        ("pause_owned", False, "ownership_invalid"),
        ("output_owned", False, "ownership_invalid"),
        ("final_version_current", False, "revision_stale"),
        ("speech_epoch_current", False, "speech_epoch_stale"),
        ("user_silent", False, "user_not_silent"),
        ("genuine_final", False, "final_provenance_invalid"),
        ("final_provenance", "synthetic_interim_commit", "final_provenance_invalid"),
        ("nonempty_final", False, "final_text_missing"),
        ("canonical_eot_matches", False, "canonical_eot_mismatch"),
        ("interruptible", False, "handle_unavailable"),
        ("done", True, "handle_unavailable"),
        ("interrupted", True, "handle_unavailable"),
        ("can_pause", False, "output_unavailable"),
        ("shutting_down", True, "lifecycle_unavailable"),
        ("handoff", True, "lifecycle_unavailable"),
    ],
)
@pytest.mark.parametrize("rule", [False, True])
def test_every_eligibility_and_ownership_predicate_is_required(field, value, reason, rule):
    policy = module()
    state = eligible()
    state[field] = value
    state["contextual_backchannel"] = rule
    assert policy.decide(state, confident_score(), now=10.1) == {"accept": False, "reason": reason}


def test_context_bound_ack_rule_needs_no_model_score_but_keeps_the_deadline():
    policy = module()
    state = eligible() | {"contextual_backchannel": True}
    assert policy.decide(state, None, now=10.1) == {
        "accept": True, "reason": "contextual_backchannel",
    }
    assert policy.decide(state, None, now=10.750001)["reason"] == "deadline_expired"


def test_deadline_never_resets_and_epsilon_late_abstains():
    policy = module()
    state = eligible()
    state["boundary_at"] = 20.0
    state["deadline_at"] = 20.75
    assert policy.decide(state, confident_score(), now=20.750001)["reason"] == "deadline_expired"
    state["boundary_at"] = 20.4  # repeated callbacks cannot move the owned deadline
    assert policy.decide(state, confident_score(), now=20.750001)["reason"] == "deadline_invalid"


@pytest.mark.parametrize(
    "score",
    [
        confident_score(status="BUSY"),
        confident_score(status="LATE"),
        confident_score(status="ERROR"),
        confident_score(top_action="start_speaking"),
        confident_score(unique_top=False),
        confident_score(probabilities={"continue_speaking": 0.799999}),
        confident_score(probabilities={"continue_speaking": math.nan}),
        confident_score(final_version=5),
        confident_score(final_text="Yes"),
    ],
)
def test_semantic_result_must_be_current_finite_unique_top_continue(score):
    policy = module()
    assert policy.decide(eligible(), score, now=10.2)["accept"] is False


def test_text_or_source_labels_cannot_enable_recovery():
    policy = module()
    state = eligible() | {"genuine_final": False, "source_label": "known_false_stop", "case_id": "fresh-v05-023"}
    assert policy.decide(state, confident_score(), now=10.1)["accept"] is False
