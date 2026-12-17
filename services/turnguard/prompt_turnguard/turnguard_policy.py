"""Pure, fail-closed final recovery decision."""
import math

GRACE_SECONDS, THRESHOLD = 0.75, 0.80


def _finite(value):
    return type(value) in (int, float) and math.isfinite(value)


def _result(reason):
    return {"accept": reason in {"semantic_continue_speaking", "contextual_backchannel"}, "reason": reason}


def decide(state, score, *, now):
    if not all(state.get(key) is True for key in (
        "activity_owned", "session_owned", "handle_owned", "pause_owned", "output_owned"
    )):
        return _result("ownership_invalid")
    if state.get("final_version_current") is not True:
        return _result("revision_stale")
    if state.get("speech_epoch_current") is not True:
        return _result("speech_epoch_stale")
    if state.get("user_silent") is not True:
        return _result("user_not_silent")
    if (state.get("genuine_final") is not True
            or state.get("final_provenance") != "native_final_callback"):
        return _result("final_provenance_invalid")
    if state.get("nonempty_final") is not True:
        return _result("final_text_missing")
    if state.get("canonical_eot_matches") is not True:
        return _result("canonical_eot_mismatch")
    if (state.get("interruptible") is not True or state.get("done") is not False
            or state.get("interrupted") is not False):
        return _result("handle_unavailable")
    if state.get("can_pause") is not True:
        return _result("output_unavailable")
    if state.get("shutting_down") is not False or state.get("handoff") is not False:
        return _result("lifecycle_unavailable")
    boundary, deadline = state.get("boundary_at"), state.get("deadline_at")
    if (not all(_finite(value) for value in (boundary, deadline, now))
            or deadline != boundary + GRACE_SECONDS or now < boundary):
        return _result("deadline_invalid")
    if now > deadline:
        return _result("deadline_expired")
    # The runtime's narrow, context-bound ack rule avoids model latency, but
    # never bypasses ownership, FINAL/EOT, silence, lifecycle or time fences.
    if state.get("contextual_backchannel") is True:
        return _result("contextual_backchannel")
    if not isinstance(score, dict) or score.get("status") != "OK":
        return _result("semantic_unavailable")
    if (score.get("final_version") != state.get("final_version")
            or score.get("final_text") != state.get("final_text")):
        return _result("semantic_stale")
    probabilities = score.get("probabilities")
    probability = probabilities.get("continue_speaking") if isinstance(probabilities, dict) else None
    if (score.get("top_action") != "continue_speaking" or score.get("unique_top") is not True
            or not _finite(probability) or not THRESHOLD <= probability <= 1):
        return _result("semantic_not_confident_continue")
    return _result("semantic_continue_speaking")
