import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { StyleSheet, Text, TextInput } from "react-native";
import { Button, Card, NativeSheet, SegmentedControl } from "../ui/components/index.ts";
import { dynamicTypeProps, spacing, useMobileTheme } from "../ui/theme.ts";
import { Markdown } from "./ChatView.tsx";
import { createNotesController } from "./notes.ts";
import type { SessionsRuntime } from "./runtime.ts";

export function NotesDrawer({
  visible,
  runtime,
  onClose,
}: {
  visible: boolean;
  runtime: SessionsRuntime;
  onClose: () => void;
}) {
  const { colors, styles: base } = useMobileTheme();
  const notes = useMemo(
    () => createNotesController({ client: runtime.client, hosted: runtime.hosted }),
    [runtime],
  );
  const state = useSyncExternalStore(notes.subscribe, notes.getSnapshot, notes.getSnapshot);
  const [mode, setMode] = useState<"edit" | "preview">("edit");
  const { editing } = state;

  useEffect(() => {
    if (visible) void notes.list();
  }, [visible, notes]);

  return (
    <NativeSheet
      visible={visible}
      title="Notes"
      subtitle="Markdown, shared with the workspace"
      onClose={onClose}
    >
      {state.error ? (
        <Text accessibilityRole="alert" style={base.error}>
          {state.error}
        </Text>
      ) : null}
      {editing ? (
        <>
          <TextInput
            accessibilityLabel="Note title"
            placeholder="Title"
            placeholderTextColor={colors.muted}
            style={base.input}
            value={editing.title}
            onChangeText={(title) => notes.edit({ title })}
          />
          <SegmentedControl<"edit" | "preview">
            accessibilityLabel="Note view"
            value={mode}
            onChange={setMode}
            options={[
              { value: "edit", label: "Edit" },
              { value: "preview", label: "Preview" },
            ]}
          />
          {mode === "edit" ? (
            <TextInput
              accessibilityLabel="Note text"
              multiline
              placeholder="Write Markdown…"
              placeholderTextColor={colors.muted}
              style={[base.input, styles.body]}
              value={editing.body}
              onChangeText={(body) => notes.edit({ body })}
            />
          ) : (
            <Markdown source={editing.body} />
          )}
          <Button
            label={state.dirty ? "Save" : "Saved"}
            variant="primary"
            fullWidth
            loading={state.busy}
            disabled={!state.dirty}
            onPress={() => void notes.save()}
          />
          <Button label="All notes" variant="ghost" fullWidth onPress={() => notes.close()} />
        </>
      ) : (
        <>
          <Button label="New note" icon="plus" fullWidth onPress={() => notes.create()} />
          {state.notes.map((note) => (
            <Card
              key={note.id}
              onPress={() => void notes.open(note.id)}
              accessibilityLabel={`Open note ${note.title}`}
              style={styles.row}
            >
              <Text {...dynamicTypeProps("subheading")} style={base.subheading}>
                {note.title}
              </Text>
            </Card>
          ))}
          {!state.busy && state.notes.length === 0 && !state.error ? (
            <Text style={base.muted}>No notes yet.</Text>
          ) : null}
        </>
      )}
    </NativeSheet>
  );
}

const styles = StyleSheet.create({
  body: { minHeight: 220, textAlignVertical: "top" },
  row: { padding: spacing[12] },
});
