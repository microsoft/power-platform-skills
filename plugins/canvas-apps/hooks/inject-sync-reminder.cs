#:property PublishAot=false

using System.Text.Json;

// Prompt hook for the canvas-apps plugin.
//
// The hook injects guidance instead of calling sync_canvas directly because it only
// receives the session cwd, not the per-app working directory. A blanket sync could
// overwrite the wrong directory or clobber local edits that have not been pushed.
const string Reminder =
    "Canvas Apps coauthoring reminder: " +
    "For a fresh request in an active Canvas Authoring session, use `sync_canvas` " +
    "in a dedicated empty directory or a clean directory containing only this app's YAML. " +
    "Never sync over an uncompiled draft or a directory containing CREATE or EDIT plans. " +
    "When resuming a plan, follow the Canvas skill's resume instructions. If no coauthoring " +
    "session is active, or the request is unrelated to a canvas app, skip the sync.";

try
{
    var rawInput = await Console.In.ReadToEndAsync();
    string? transformedPrompt = null;

    try
    {
        using var input = JsonDocument.Parse(rawInput);
        if (input.RootElement.ValueKind == JsonValueKind.Object &&
            input.RootElement.TryGetProperty("transformedPrompt", out var prompt) &&
            prompt.ValueKind == JsonValueKind.String)
        {
            transformedPrompt = prompt.GetString();
        }
    }
    catch (JsonException)
    {
        // Hook failures must not block the user's prompt. If parsing fails, emit the
        // Claude Code additional-context shape (Copilot will ignore it).
    }

    using var writer = new Utf8JsonWriter(Console.OpenStandardOutput());
    writer.WriteStartObject();

    if (transformedPrompt is not null)
    {
        writer.WriteString(
            "modifiedTransformedPrompt",
            $"{transformedPrompt}\n\n{Reminder}");
    }
    else
    {
        writer.WriteStartObject("hookSpecificOutput");
        writer.WriteString("hookEventName", "UserPromptSubmit");
        writer.WriteString("additionalContext", Reminder);
        writer.WriteEndObject();
    }

    writer.WriteEndObject();
    writer.Flush();
}
catch
{
    // Hooks are advisory and must never prevent the host from processing a prompt.
}
