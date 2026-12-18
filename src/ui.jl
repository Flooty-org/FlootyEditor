function _editor_json_args(args)
    raw = args isa Tuple ? (isempty(args) ? "" : args[1]) : args
    raw isa AbstractString || return Dict{String,Any}()
    s = String(raw)
    isempty(s) && return Dict{String,Any}()
    obj = try
        JSON.parse(s)
    catch
        return Dict{String,Any}()
    end
    return obj isa JSON.Object ? obj : Dict{String,Any}()
end

_editor_json_str(obj, key, default = "") = begin
    v = get(obj, key, nothing)
    v isa AbstractString ? String(v) : String(default)
end

_editor_json_ok() = "{\"success\":true}"
_editor_error_json(message) = JSON.json(Dict("success" => false, "error" => String(message)))

const EDITOR_TABS = Dict{String,Any}()
const EDITOR_TABS_LOCK = ReentrantLock()

"Agent-facing view of open editor files across all editor sessions."
function editor_tabs_snapshot()::String
    lock(EDITOR_TABS_LOCK) do
        isempty(EDITOR_TABS) && return ""
        lines = String["EDITOR TABS (open files in the code editor):"]
        for (sid, info) in EDITOR_TABS
            tabs = get(info, "tabs", Any[])
            active = String(get(info, "active", ""))
            push!(lines, "session=" * String(sid) * " active=" * active)
            for t in tabs
                t isa AbstractDict || continue
                path = String(get(t, "path", ""))
                mark = path == active ? "*" : " "
                push!(lines, "  " * mark * " " * path)
            end
        end
        join(lines, "\n")
    end
end

"""
    _editor_bind_async!(bridge, name, f)

Register a JS binding whose work runs on a worker thread (never the UI/main
thread). `f` may return an already-encoded JSON string or a Julia value; the
promise is resolved on the UI thread with that result.
"""
function _editor_bind_async!(bridge, name::AbstractString, f::Function)
    try
        FlootyAbstract.web_bind_raw!(bridge, String(name)) do seq, args
            Threads.@spawn begin
                local s::String
                local ok = true
                try
                    v = f(Tuple(args))
                    s = v isa AbstractString ? String(v) : JSON.json(v)
                catch err
                    @debug "async editor binding failed" binding = String(name) exception = err
                    ok = false
                    s = JSON.json(sprint(showerror, err))
                end
                verb = ok ? "resolve" : "reject"
                FlootyAbstract.web_eval!(bridge,
                    "window._rpc[$seq] && (window._rpc[$seq].$(verb)($s); delete window._rpc[$seq]);")
            end
            return nothing
        end
    catch err
        # Bridge without raw binding support: fall back to a synchronous bind.
        @debug "raw binding unavailable; editor sync fallback" binding = String(name) exception = err
        FlootyAbstract.web_bind!(bridge, String(name), function (args)
            v = f(Tuple(args))
            v isa AbstractString ? String(v) : JSON.json(v)
        end)
    end
    return bridge
end

function register_ui_bindings!(bridge;
        new_session_handler = nothing,
        event_handler = nothing,
        list_handler = nothing,
        toggle_handler = nothing,
        review_handler = nothing,
        git_diff_handler = nothing,
        read_handler = nothing,
        grep_handler = nothing)
    _editor_bind_async!(bridge, "flootyNewEditorSession", function (args)
        payload = _editor_json_args(args)
        new_session_handler === nothing && return _editor_error_json("no editor spawner installed")
        parent_id = _editor_json_str(payload, :parent_id, _editor_json_str(payload, "parent_id"))
        path = _editor_json_str(payload, :path, _editor_json_str(payload, "path"))
        name = _editor_json_str(payload, :name, _editor_json_str(payload, "name"))
        content = _editor_json_str(payload, :content, _editor_json_str(payload, "content"))
        relation = _editor_json_str(payload, :relation, _editor_json_str(payload, "relation"))
        if applicable(new_session_handler, parent_id, path, name, content, relation)
            Base.invokelatest(new_session_handler, parent_id, path, name, content, relation)
        else
            Base.invokelatest(new_session_handler, parent_id, path, name, content)
        end
        _editor_json_ok()
    end)

    _editor_bind_async!(bridge, "flootyEditorEvent", function (args)
        payload = _editor_json_args(args)
        event_handler === nothing && return _editor_error_json("no editor event handler installed")
        kind = _editor_json_str(payload, :kind, _editor_json_str(payload, "kind"))
        sessionId = _editor_json_str(payload, :session, _editor_json_str(payload, "session"))
        Base.invokelatest(event_handler, kind, sessionId, payload)
        _editor_json_ok()
    end)

    _editor_bind_async!(bridge, "flootyEditorReview", function (args)
        payload = _editor_json_args(args)
        review_handler === nothing && return _editor_error_json("no editor review handler installed")
        sessionId = _editor_json_str(payload, :session, _editor_json_str(payload, "session"))
        path = _editor_json_str(payload, :path, _editor_json_str(payload, "path"))
        JSON.json(Base.invokelatest(review_handler, sessionId, path))
    end)

    _editor_bind_async!(bridge, "flootyEditorGitDiff", function (args)
        payload = _editor_json_args(args)
        git_diff_handler === nothing && return _editor_error_json("no editor git diff handler installed")
        sessionId = _editor_json_str(payload, :session, _editor_json_str(payload, "session"))
        path = _editor_json_str(payload, :path, _editor_json_str(payload, "path"))
        JSON.json(Base.invokelatest(git_diff_handler, sessionId, path))
    end)

    _editor_bind_async!(bridge, "flootyEditorListFiles", function (args)
        payload = _editor_json_args(args)
        list_handler === nothing && return _editor_error_json("no editor file list handler installed")
        sessionId = _editor_json_str(payload, :session, _editor_json_str(payload, "session"))
        root = _editor_json_str(payload, :root, _editor_json_str(payload, "path"))
        files = String(Base.invokelatest(list_handler, sessionId, root))
        "{\"success\":true,\"files\":" * files * "}"
    end)

    _editor_bind_async!(bridge, "flootyEditorToggleDirectory", function (args)
        payload = _editor_json_args(args)
        toggle_handler === nothing && return _editor_error_json("no editor directory handler installed")
        sessionId = _editor_json_str(payload, :session, _editor_json_str(payload, "session"))
        root = _editor_json_str(payload, :root, _editor_json_str(payload, "root"))
        path = _editor_json_str(payload, :path, _editor_json_str(payload, "path"))
        files = String(Base.invokelatest(toggle_handler, sessionId, root, path))
        "{\"success\":true,\"files\":" * files * "}"
    end)

    _editor_bind_async!(bridge, "flootyEditorRead", function (args)
        payload = _editor_json_args(args)
        read_handler === nothing && return _editor_error_json("no editor read handler installed")
        sessionId = _editor_json_str(payload, :session, _editor_json_str(payload, "session"))
        path = _editor_json_str(payload, :path, _editor_json_str(payload, "path"))
        String(Base.invokelatest(read_handler, sessionId, path))
    end)

    _editor_bind_async!(bridge, "flootyEditorGrep", function (args)
        payload = _editor_json_args(args)
        grep_handler === nothing && return _editor_error_json("no editor grep handler installed")
        sessionId = _editor_json_str(payload, :session, _editor_json_str(payload, "session"))
        query = _editor_json_str(payload, :query, _editor_json_str(payload, "query"))
        JSON.json(Base.invokelatest(grep_handler, sessionId, query))
    end)

    _editor_bind_async!(bridge, "flootyEditorTabsChanged", function (args)
        payload = _editor_json_args(args)
        sid = _editor_json_str(payload, :session, _editor_json_str(payload, "session"))
        tabs = get(payload, "tabs", Any[])
        active = _editor_json_str(payload, :active, _editor_json_str(payload, "active"))
        lock(EDITOR_TABS_LOCK) do
            EDITOR_TABS[sid] = Dict("tabs" => tabs, "active" => active)
        end
        _editor_json_ok()
    end)

    return bridge
end

function _editor_escape_js(s::AbstractString)
    replace(String(s),
        '\\' => "\\\\", '"' => "\\\"", '\n' => "\\n",
        '\r' => "\\r", '\t' => "\\t",
        '<' => "\\u003c", '>' => "\\u003e", '&' => "\\u0026")
end

function add_editor_tab_ui!(bridge, id::AbstractString, name::AbstractString, editor_id::AbstractString;
                           root_id::AbstractString = "", parent_id::AbstractString = "")
    script = "if (typeof window.flootyAddEditorTab === 'function') " *
             "window.flootyAddEditorTab(\"" * _editor_escape_js(String(id)) * "\", \"" *
             _editor_escape_js(String(name)) * "\", \"" * _editor_escape_js(String(editor_id)) *
             "\", \"" * _editor_escape_js(String(root_id)) * "\", \"" *
             _editor_escape_js(String(parent_id)) * "\");"
    FlootyAbstract.web_eval!(bridge, script)
    return true
end