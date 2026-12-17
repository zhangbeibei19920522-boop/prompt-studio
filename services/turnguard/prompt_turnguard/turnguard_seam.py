"""Session-local SDK seams, adapted from prompt_qa_studio 11b3a634.

Refuse any SDK source drift. Never modify SDK files/classes/shared globals.
"""
import ast
import hashlib
from pathlib import Path
from livekit.agents.voice.agent_activity import AgentActivity

from .livekit_turn_takeover import add_queue_takeover, cancel_superseded_replies

ACTIVITY_SHA256 = "ffedec155613bfd830d09432fe549f37f23003d6e6d26b1e9a8ee04146c685ef"
ORIGINAL_FINAL = AgentActivity.on_final_transcript
ORIGINAL_USER_TASK = AgentActivity._user_turn_completed_task
ORIGINAL_CANCEL = AgentActivity._cancel_speech_pause

def load_source_pinned_methods(*, source=None):
    path = Path(ORIGINAL_FINAL.__code__.co_filename)
    raw = path.read_bytes() if source is None else source
    digest = hashlib.sha256(raw).hexdigest()
    if path.is_symlink() or digest != ACTIVITY_SHA256:
        raise ValueError("SDK_activity_source_changed")
    tree = ast.parse(raw)
    cls = next(node for node in tree.body if isinstance(node, ast.ClassDef) and node.name == "AgentActivity")
    final = next(node for node in cls.body if isinstance(node, ast.FunctionDef)
        and node.name == "on_final_transcript")
    timer = next(node for node in cls.body if isinstance(node, ast.FunctionDef)
        and node.name == "_start_false_interruption_timer")
    user_task = next(node for node in cls.body if isinstance(node, ast.AsyncFunctionDef)
        and node.name == "_user_turn_completed_task")
    cancel = next(node for node in cls.body if isinstance(node, ast.AsyncFunctionDef)
        and node.name == "_cancel_speech_pause")
    callbacks = [node for node in timer.body if isinstance(node, ast.FunctionDef)
        and node.name == "_on_false_interruption"]
    calls = [node for node in ast.walk(final) if isinstance(node, ast.Call)
        and isinstance(node.func, ast.Attribute) and node.func.attr == "_cancel_speech_pause"]
    current_blocks = [node for node in user_task.body if isinstance(node, ast.If)
        and any(isinstance(item, ast.NamedExpr) and isinstance(item.target, ast.Name)
            and item.target.id == "current_speech" for item in ast.walk(node.test))]
    if (len(callbacks) != 1 or len(calls) != 1 or len(current_blocks) != 1
            or final.body[0].__class__ is not ast.If):
        raise ValueError("SDK_activity_AST_context_changed")
    observe = ast.parse("_turnguard_final_episode = _final_recovery_observe(self, ev)").body[0]
    final.body.insert(1, observe)
    boundary = ast.parse("_final_recovery_boundary(self, _turnguard_final_episode)").body[0]
    final.body.insert(-1, boundary)
    call = calls[0]
    call.func = ast.Name(id="_final_recovery_cancel", ctx=ast.Load())
    call.args = [ast.Name(id="self", ctx=ast.Load()),
        ast.Name(id="_turnguard_final_episode", ctx=ast.Load())]
    resume = ast.FunctionDef(name="_native_final_recovery_resume",
        args=ast.arguments(posonlyargs=[], args=[ast.arg(arg="self"), ast.arg(arg="timeout")],
            kwonlyargs=[], kw_defaults=[], defaults=[]), body=callbacks[0].body,
        decorator_list=[], returns=None, type_comment=None, type_params=[])
    current_blocks[0].test = ast.BoolOp(op=ast.And(), values=[current_blocks[0].test,
        ast.UnaryOp(op=ast.Not(), operand=ast.Call(
            func=ast.Name(id="_final_recovery_protect_current", ctx=ast.Load()),
            args=[ast.Name(id="self", ctx=ast.Load()), ast.Name(id="current_speech", ctx=ast.Load()),
                ast.Name(id="info", ctx=ast.Load()),
                ast.Name(id="_turnguard_episode", ctx=ast.Load())], keywords=[]))])
    user_task.args.kwonlyargs.append(ast.arg(arg="_turnguard_episode"))
    user_task.args.kw_defaults.append(ast.Constant(value=None))
    realtime_blocks = [node for node in user_task.body if isinstance(node, ast.If)
        and ast.unparse(node.test) == "isinstance(self.llm, llm.RealtimeModel)"]
    if len(realtime_blocks) != 2:
        raise ValueError("SDK_user_task_skip_AST_context_changed")
    user_task.body.insert(user_task.body.index(realtime_blocks[0]), ast.parse(
        "_final_recovery_validate_skip(self, _turnguard_episode, info)").body[0])
    task_cancels = [node for node in ast.walk(user_task) if isinstance(node, ast.Call)
        and isinstance(node.func, ast.Attribute) and node.func.attr == "_cancel_speech_pause"]
    if len(task_cancels) != 1:
        raise ValueError("SDK_user_task_cancel_AST_context_changed")
    task_cancels[0].func = ast.Name(id="_final_recovery_native_cancel", ctx=ast.Load())
    task_cancels[0].args = [ast.Name(id="self", ctx=ast.Load()),
        ast.Name(id="_turnguard_episode", ctx=ast.Load()), *task_cancels[0].args]
    cancel.name = "_owned_native_cancel"
    cancel.args.kwonlyargs.append(ast.arg(arg="_turnguard_episode"))
    cancel.args.kw_defaults.append(ast.Constant(value=None))
    timer_cancel = [node for node in cancel.body if isinstance(node, ast.Expr)
        and isinstance(node.value, ast.Call)
        and ast.unparse(node.value.func) == "self._cancel_false_interruption_timer"]
    clear_pause = [node for node in cancel.body if isinstance(node, ast.Assign)
        and ast.unparse(node) == "self._paused_speech = None"]
    if len(timer_cancel) != 1 or len(clear_pause) != 1:
        raise ValueError("SDK_cancel_pause_AST_context_changed")
    for boundary_node in (timer_cancel[0], clear_pause[0]):
        cancel.body.insert(cancel.body.index(boundary_node), ast.parse(
            "if not _final_recovery_owns_pause(self, _turnguard_episode):\n    return False").body[0])
    cancel.body.append(ast.Return(value=ast.Constant(value=True)))
    add_queue_takeover(user_task)
    module = ast.fix_missing_locations(ast.Module(body=[final, resume, user_task, cancel], type_ignores=[]))
    namespace = dict(ORIGINAL_FINAL.__globals__)
    namespace.update(
        _cdm_cancel_superseded_replies=cancel_superseded_replies,
        _final_recovery_observe=lambda activity, event: activity._turnguard_recovery.observe_final(event),
        _final_recovery_cancel=lambda activity, episode, old_task=None:
            activity._turnguard_recovery.final_cancel(episode, old_task),
        _final_recovery_boundary=lambda activity, episode:
            activity._turnguard_recovery.boundary_enter(episode),
        _final_recovery_protect_current=lambda activity, handle, info, episode:
            activity._turnguard_recovery.protect_foreign(episode, handle, info),
        _final_recovery_validate_skip=lambda activity, episode, info:
            activity._turnguard_recovery.validate_skip(episode, info),
        _final_recovery_owns_pause=lambda activity, episode:
            activity._turnguard_recovery.owns_pause(episode),
        _final_recovery_native_cancel=lambda activity, episode, old_task:
            activity._turnguard_recovery.fallback(episode, old_task=old_task),
    )
    exec(compile(module, str(path), "exec"), namespace)
    return namespace["on_final_transcript"], namespace["_native_final_recovery_resume"], namespace["_user_turn_completed_task"], namespace["_owned_native_cancel"]
