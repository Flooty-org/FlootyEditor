module FlootyEditor

using Dates
using UUIDs
using JSON
using StructUtils
import FlootyAbstract
import FlootyAbstract: AbstractSessionLayer, SessionLayerDescriptor, register_session_layer!

export EditorLayerError, EditorEvent, EditorSession, EditorChange, ReviewComment, EditorStateView
export add_review_comment!, resolve_review_comment!, close_review_comment!, delete_review_comment!, review_comments, review_comments_for_paths, format_review_comments, recent_changes
export editor_assets, editor_asset, editor_url, register_editor_layer!, register_ui_bindings!, add_editor_tab_ui!, editor_tabs_snapshot
export open_editor, close_editor!, close_all_editors!, editor_session, editor_sessions, editor_state
export set_file!, set_content!, get_content, update_content!, mark_saved!, mark_dirty!
export set_selection!, set_cursor!, insert_text!, replace_range!, goto_line!
export register_editor_listener!, unregister_editor_listener!, dispatch_editor_command!, handle_viewer_event!

struct EditorLayerError <: Exception
    message::String
end

Base.showerror(io::IO, err::EditorLayerError) = print(io, err.message)

struct EditorEvent
    session_id::String
    kind::Symbol
    payload::Dict{String,Any}
    timestamp::DateTime
end

struct EditorChange
    path::String
    source::String
    before::String
    after::String
    timestamp::DateTime
end

mutable struct ReviewComment
    id::String
    path::String
    line::Int
    end_line::Int
    body::String
    parent_id::String
    author::String
    status::String
    resolved::Bool
    created_at::DateTime
end

mutable struct EditorSession <: AbstractSessionLayer
    id::String
    parent::Union{Nothing,String}
    children::Vector{String}
    path::String
    project_root::String
    url::String
    status::String
    interfaces::Vector{Symbol}
    layout::Symbol
    language::String
    dirty::Bool
    content::String
    selection_start::Int
    selection_end::Int
    line::Int
    column::Int
    created_at::Float64
    viewer_version::String
    recent_changes::Vector{EditorChange}
    review_comments::Vector{ReviewComment}
end

function EditorSession(id::AbstractString, path::AbstractString = ""; parent::Union{Nothing,AbstractString} = nothing,
                       url::Union{Nothing,AbstractString} = nothing,
                       project_root::AbstractString = dirname(String(path)),
                       language::AbstractString = endswith(lowercase(String(path)), ".typ") ? "typst" : "text",
                       viewer_version::AbstractString = "0.1.0")
    sid = String(id)
    filepath = String(path)
    parentString = parent === nothing ? nothing : String(parent)
    existsAndFile = isfile(filepath)
    contents = existsAndFile ? read(filepath, String) : ""
    status = existsAndFile ? "ready" : "empty"
    sessionUrl = url === nothing ? editor_url(sid) : String(url)
    EditorSession(sid, parentString, String[], filepath, String(project_root), sessionUrl, status,
                  Symbol[:editor, :chat], :editor, String(language), false, contents, 0, 0, 1, 1,
                  time(), String(viewer_version), EditorChange[], ReviewComment[])
end

const EDITOR_SESSIONS = Dict{String,EditorSession}()
const EDITOR_LISTENERS = Dict{String,Vector{Any}}()
const EDITOR_LOCK = ReentrantLock()
const ASSET_DIR = normpath(@__DIR__, "..", "assets", "editor")

editor_assets() = ASSET_DIR

function editor_asset(path::AbstractString = "index.html")
    isempty(path) && throw(EditorLayerError("empty editor asset path"))
    file = normpath(ASSET_DIR, path)
    withinPackage = file == ASSET_DIR || startswith(file, ASSET_DIR * Base.Filesystem.path_separator)
    withinPackage && isfile(file) || throw(EditorLayerError("editor asset not found: $path"))
    file
end

editor_url(session::EditorSession; kwargs...) = editor_url(session.id; kwargs...)

function editor_url(id::AbstractString; prefix::AbstractString = "/editor/index.html")
    base = strip(String(prefix))
    isempty(base) && throw(EditorLayerError("editor URL prefix cannot be empty"))
    base * (contains(base, "?") ? "&" : "?") * "session=" * string(id)
end

function open_editor(path::AbstractString = ""; id::AbstractString = "editor-" * string(uuid4()),
                      parent::Union{Nothing,AbstractString} = nothing,
                      project_root::AbstractString = dirname(String(path)),
                      allow_missing::Bool = false)
    path = strip(String(path))
    if !allow_missing && !isempty(path) && !ispath(path)
        throw(EditorLayerError("editor path not found: $path"))
    end
    session = EditorSession(String(id), path; parent = parent, project_root = project_root)
    lock(EDITOR_LOCK) do
        haskey(EDITOR_SESSIONS, session.id) && throw(EditorLayerError("editor session already exists: $(session.id)"))
        EDITOR_SESSIONS[session.id] = session
        EDITOR_LISTENERS[session.id] = Any[]
    end
    return session
end

function editor_session(id::AbstractString)
    session = lock(EDITOR_LOCK) do
        get(EDITOR_SESSIONS, String(id), nothing)
    end
    session === nothing && throw(EditorLayerError("editor session not found: $id"))
    session
end

editor_sessions() = lock(EDITOR_LOCK) do
    collect(values(EDITOR_SESSIONS))
end

StructUtils.@defaults struct EditorStateView
    id::String
    parent::Union{Nothing,String}
    children::Vector{String}
    path::String
    project_root::String
    url::String
    status::String
    interfaces::Vector{Symbol}
    layout::Symbol
    language::String
    dirty::Bool
    content::String
    selection_start::Int
    selection_end::Int
    line::Int
    column::Int
    created_at::Float64
    viewer_version::String
    recent_changes::Vector{EditorChange}
    review_comments::Vector{ReviewComment}
end

function editor_state(session::EditorSession)
    EditorStateView(
        session.id,
        session.parent,
        copy(session.children),
        session.path,
        session.project_root,
        session.url,
        session.status,
        copy(session.interfaces),
        session.layout,
        session.language,
        session.dirty,
        session.content,
        session.selection_start,
        session.selection_end,
        session.line,
        session.column,
        session.created_at,
        session.viewer_version,
        copy(session.recent_changes),
        copy(session.review_comments),
    )
end

editor_state(id::AbstractString) = editor_state(editor_session(id))

_emit(session::EditorSession, kind::Symbol, payload::Dict{String,Any} = Dict{String,Any}()) = begin
    event = EditorEvent(session.id, kind, copy(payload), now(UTC))
    listeners = lock(EDITOR_LOCK) do
        copy(get(EDITOR_LISTENERS, session.id, Any[]))
    end
    for listener in listeners
        try
            listener(event)
        catch err
            @debug "Editor listener failed" exception = (err, catch_backtrace())
        end
    end
    event
end

function set_file!(session::EditorSession, path::AbstractString;
                   read_content::Bool = true, allow_missing::Bool = false)
    path = strip(String(path))
    isempty(path) && throw(EditorLayerError("editor path cannot be empty"))
    allow_missing || ispath(path) || throw(EditorLayerError("editor path not found: $path"))
    contents = read_content && isfile(path) ? read(path, String) : ""
    lock(EDITOR_LOCK) do
        session.path = path
        session.project_root = dirname(path)
        session.language = endswith(lowercase(path), ".typ") ? "typst" : "text"
        session.content = contents
        session.dirty = false
        session.status = "ready"
        session.selection_start = 0
        session.selection_end = 0
        session.line = 1
        session.column = 1
    end
    _emit(session, :file_set, Dict{String,Any}("path" => path, "content" => contents, "language" => session.language))
    session
end

function _record_editor_change!(session::EditorSession, source::AbstractString, before::AbstractString, after::AbstractString)
    before == after && return session
    change = EditorChange(session.path, String(source), String(before), String(after), now(UTC))
    lock(EDITOR_LOCK) do
        push!(session.recent_changes, change)
        length(session.recent_changes) > 50 &&
            deleteat!(session.recent_changes, 1:length(session.recent_changes) - 50)
    end
    _emit(session, :change_recorded, Dict{String,Any}(
        "path" => change.path,
        "source" => change.source,
        "before" => change.before,
        "after" => change.after,
    ))
    return session
end

function add_review_comment!(session::EditorSession, path::AbstractString, line::Integer,
                             body::AbstractString; end_line::Integer = line,
                             parent_id::AbstractString = "", author::AbstractString = "user",
                             status::AbstractString = "open")
    text = strip(String(body))
    isempty(text) && throw(EditorLayerError("review comment cannot be empty"))
    firstLine = Int(line)
    lastLine = max(firstLine, Int(end_line))
    comment = ReviewComment("review-" * string(uuid4()), String(path), firstLine, lastLine, String(text),
                            String(parent_id), String(author), String(status), false, now(UTC))
    lock(EDITOR_LOCK) do
        push!(session.review_comments, comment)
    end
    _emit(session, :review_comment, Dict{String,Any}(
        "id" => comment.id,
        "path" => comment.path,
        "line" => comment.line,
        "end_line" => comment.end_line,
        "body" => comment.body,
        "parent_id" => comment.parent_id,
        "author" => comment.author,
        "status" => comment.status,
    ))
    return comment
end

function resolve_review_comment!(session::EditorSession, id::AbstractString)
    lock(EDITOR_LOCK) do
        for comment in session.review_comments
            comment.id == String(id) || continue
            comment.resolved = true
            _emit(session, :review_comment_resolved, Dict{String,Any}("id" => comment.id, "path" => comment.path))
            return comment
        end
    end
    nothing
end

function close_review_comment!(session::EditorSession, id::AbstractString)
    lock(EDITOR_LOCK) do
        for comment in session.review_comments
            comment.id == String(id) || continue
            comment.status = "closed"
            _emit(session, :review_comment_closed, Dict{String,Any}("id" => comment.id, "path" => comment.path))
            return comment
        end
    end
    nothing
end

function delete_review_comment!(session::EditorSession, id::AbstractString)
    removed = String(id)
    lock(EDITOR_LOCK) do
        filter!(comment -> comment.id != removed && comment.parent_id != removed,
                session.review_comments)
    end
    _emit(session, :review_comment_deleted, Dict{String,Any}("id" => removed))
    return nothing
end

review_comments(session::EditorSession) = lock(EDITOR_LOCK) do; copy(session.review_comments); end
recent_changes(session::EditorSession) = lock(EDITOR_LOCK) do; copy(session.recent_changes); end

review_comments() = lock(EDITOR_LOCK) do
    out = ReviewComment[]
    for session in values(EDITOR_SESSIONS)
        append!(out, session.review_comments)
    end
    out
end

review_comments_for_paths(paths::AbstractVector{<:AbstractString}) = begin
    wanted = String[String(p) for p in paths]
    filter(review_comments()) do comment
        path = String(comment.path)
        any(root -> path == root || startswith(path, String(root) * "/"), wanted)
    end
end

format_review_comments(comments::AbstractVector{<:ReviewComment}) = begin
    unresolved = filter(c -> !c.resolved, comments)
    isempty(unresolved) ? "" : join(
        [begin
            location = c.end_line > c.line ? "$(c.path):$(c.line)-$(c.end_line)" : "$(c.path):$(c.line)"
            reply = isempty(c.parent_id) ? "" : " (reply to $(c.parent_id))"
            "- id=$(c.id) $location$reply: $(c.body) [$(c.author)]"
        end for c in unresolved], "\n")
end

function set_content!(session::EditorSession, content::AbstractString; source::AbstractString = "user")
    text = String(content)
    previous = session.content
    lock(EDITOR_LOCK) do
        session.content = text
        session.dirty = true
        session.status = "editing"
    end
    source != "viewer" && _record_editor_change!(session, source, previous, text)
    _emit(session, :content, Dict{String,Any}("content" => text, "source" => String(source), "bytes" => ncodeunits(text)))
    session
end

get_content(session::EditorSession) = session.content

update_content!(session::EditorSession, content::AbstractString; source::AbstractString = "viewer") =
    set_content!(session, content; source = source)

function mark_saved!(session::EditorSession; path::Union{Nothing,AbstractString} = nothing)
    lock(EDITOR_LOCK) do
        if path !== nothing
            session.path = String(path)
            session.project_root = dirname(String(path))
            session.language = endswith(lowercase(String(path)), ".typ") ? "typst" : "text"
        end
        session.dirty = false
        session.status = "ready"
    end
    _emit(session, :saved, Dict{String,Any}("path" => session.path))
    session
end

mark_dirty!(session::EditorSession) = begin
    lock(EDITOR_LOCK) do
        session.dirty = true
        session.status = "editing"
    end
    _emit(session, :dirty, Dict{String,Any}("path" => session.path))
    session
end

function set_selection!(session::EditorSession, start::Integer, stop::Integer; line::Integer = session.line, column::Integer = session.column)
    start >= 0 && stop >= start || throw(EditorLayerError("selection range must be non-negative and ordered"))
    lock(EDITOR_LOCK) do
        session.selection_start = Int(start)
        session.selection_end = Int(stop)
        session.line = Int(line)
        session.column = Int(column)
    end
    _emit(session, :selection, Dict{String,Any}("from" => session.selection_start, "to" => session.selection_end, "line" => session.line, "column" => session.column))
    session
end

set_cursor!(session::EditorSession, offset::Integer; line::Integer = session.line, column::Integer = session.column) =
    set_selection!(session, Int(offset), Int(offset); line = Int(line), column = Int(column))

function insert_text!(session::EditorSession, text::AbstractString; offset::Integer = session.selection_start, source::AbstractString = "agent")
    insertion = String(text)
    at = clamp(Int(offset), 0, ncodeunits(session.content))
    updated = session.content[1:prevind(session.content, at + 1)] * insertion * session.content[prevind(session.content, at + 1):end]
    set_content!(session, updated; source = source)
end

function replace_range!(session::EditorSession, from::Integer, to::Integer, text::AbstractString; source::AbstractString = "agent")
    start = max(0, Int(from))
    stop = max(start, Int(to))
    stop <= ncodeunits(session.content) || throw(EditorLayerError("replacement range out of bounds"))
    startByte = prevind(session.content, start + 1)
    stopByte = prevind(session.content, stop + 1)
    updated = session.content[1:startByte] * String(text) * session.content[stopByte:end]
    set_content!(session, updated; source = source)
end

function goto_line!(session::EditorSession, line::Integer)
    line >= 1 || throw(EditorLayerError("line must be at least 1"))
    lock(EDITOR_LOCK) do
        session.line = Int(line)
        session.column = 1
    end
    _emit(session, :goto, Dict{String,Any}("line" => session.line))
    session
end

function register_editor_listener!(session::EditorSession, listener)
    lock(EDITOR_LOCK) do
        push!(get!(EDITOR_LISTENERS, session.id, Any[]), listener)
    end
    session
end

function unregister_editor_listener!(session::EditorSession, listener)
    lock(EDITOR_LOCK) do
        listeners = get(EDITOR_LISTENERS, session.id, Any[])
        filter!(x -> !isequal(x, listener), listeners)
    end
    session
end

function dispatch_editor_command!(session::EditorSession, command::Symbol; kwargs...)
    command == :open && return set_file!(session, String(get(kwargs, :path, session.path)); allow_missing = true)
    command == :setContent && return set_content!(session, String(get(kwargs, :content, session.content)); source = String(get(kwargs, :source, "user")))
    command == :getContent && return get_content(session)
    command == :save && return mark_saved!(session; path = haskey(kwargs, :path) ? String(kwargs[:path]) : nothing)
    command == :setSelection && return set_selection!(session, Int(kwargs[:from]), Int(kwargs[:to]); line = Int(get(kwargs, :line, session.line)), column = Int(get(kwargs, :column, session.column)))
    command == :gotoLine && return goto_line!(session, Int(kwargs[:line]))
    command == :insertText && return insert_text!(session, String(kwargs[:text]); offset = Int(get(kwargs, :offset, session.selection_start)), source = String(get(kwargs, :source, "agent")))
    command == :replaceRange && return replace_range!(session, Int(kwargs[:from]), Int(kwargs[:to]), String(kwargs[:text]); source = String(get(kwargs, :source, "agent")))
    command == :reviewComment && return add_review_comment!(session,
        String(get(kwargs, :path, session.path)),
        Int(get(kwargs, :line, session.line)),
        String(get(kwargs, :body, get(kwargs, :comment, "")));
        end_line = Int(get(kwargs, :end_line, get(kwargs, :line, session.line))),
        parent_id = String(get(kwargs, :parent_id, "")),
        author = String(get(kwargs, :author, "user")),
        status = String(get(kwargs, :status, "open")))
    command == :resolveReviewComment && return resolve_review_comment!(session, String(kwargs[:id]))
    command == :closeReviewComment && return close_review_comment!(session, String(kwargs[:id]))
    command == :deleteReviewComment && return delete_review_comment!(session, String(kwargs[:id]))
    command == :close && return close_editor!(session)
    throw(EditorLayerError("unsupported editor command: $command"))
end

function handle_viewer_event!(session::EditorSession, kind::AbstractString, payload::AbstractDict = Dict{String,Any}())
    localDict = Dict{String,Any}(String(k) => v for (k, v) in payload)
    sym = Symbol(kind)
    if sym == :change
        haskey(localDict, "content") || throw(EditorLayerError("missing content"))
        return set_content!(session, String(localDict["content"]); source = String(get(localDict, "source", "viewer")))
    elseif sym == :selection
        haskey(localDict, "from") || throw(EditorLayerError("missing selection start"))
        return set_selection!(session, Int(localDict["from"]), Int(get(localDict, "to", localDict["from"])); line = Int(get(localDict, "line", session.line)), column = Int(get(localDict, "column", session.column)))
    elseif sym == :saved
        return mark_saved!(session; path = haskey(localDict, "path") ? String(localDict["path"]) : nothing)
    elseif sym == :dirty
        return mark_dirty!(session)
    elseif sym == :file_set
        haskey(localDict, "path") || throw(EditorLayerError("missing path"))
        return set_file!(session, String(localDict["path"]); read_content = get(localDict, "read_content", true), allow_missing = true)
    elseif sym == :review_comment
        return add_review_comment!(session,
            String(get(localDict, "path", session.path)),
            Int(get(localDict, "line", session.line)),
            String(get(localDict, "body", get(localDict, "comment", "")));
            end_line = Int(get(localDict, "end_line", get(localDict, "line", session.line))),
            parent_id = String(get(localDict, "parent_id", "")),
            author = String(get(localDict, "author", "user")),
            status = String(get(localDict, "status", "open")))
    elseif sym == :resolve_review_comment
        return resolve_review_comment!(session, String(get(localDict, "id", "")))
    elseif sym == :close_review_comment
        return close_review_comment!(session, String(get(localDict, "id", "")))
    elseif sym == :delete_review_comment
        return delete_review_comment!(session, String(get(localDict, "id", "")))
    end
    throw(EditorLayerError("unsupported editor viewer event: $kind"))
end

function close_editor!(session::EditorSession)
    sessionToClose = session
    event = lock(EDITOR_LOCK) do
        delete!(EDITOR_SESSIONS, sessionToClose.id)
        listeners = copy(get(EDITOR_LISTENERS, sessionToClose.id, Any[]))
        delete!(EDITOR_LISTENERS, sessionToClose.id)
        sessionToClose.status = "closed"
        (sessionToClose, listeners)
    end
    closedSession, listeners = event
    closedEvent = EditorEvent(closedSession.id, :closed, Dict{String,Any}(), now(UTC))
    for listener in listeners
        try
            listener(closedEvent)
        catch err
            @debug "Editor listener failed" exception = (err, catch_backtrace())
        end
    end
    sessionToClose
end

function close_all_editors!()
    ids = lock(EDITOR_LOCK) do
        collect(keys(EDITOR_SESSIONS))
    end
    for id in ids
        close_editor!(editor_session(id))
    end
    nothing
end

include("ui.jl")

function register_editor_layer!()
    open_layer!(; id = "editor", path = "", project_root = "", kwargs...) = begin
        root = isempty(String(project_root)) ? dirname(String(path)) : String(project_root)
        open_editor(String(path); id = String(id), project_root = root, kwargs...)
    end
    run_command!(sess, command::Symbol, payload) = dispatch_editor_command!(sess, command; (Symbol(k) => v for (k, v) in payload)...)
    register_session_layer!(SessionLayerDescriptor(
        :editor,
        "Editor",
        :document,
        Symbol[:chat, :attach, :command, :close, :split],
        sess -> sess isa EditorSession,
        open_layer!,
        (sess, target) -> sess,
        run_command!,
        sess -> close_editor!(sess),
        "/editor/",
        sess -> editor_url(sess),
        nothing
    ))
end

end # module FlootyEditor
