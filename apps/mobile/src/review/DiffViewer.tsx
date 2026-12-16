import type { DiffLineComment } from "@agentrail/contracts";
import type { Result } from "@agentrail/sdk";
import { type PropsWithChildren, useEffect, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { Button, NativeSheet, StatusPill } from "../ui/components/index.ts";
import {
  createMobileStyles,
  dynamicTypeProps,
  minTouchTarget,
  monoFontFamily,
  radii,
  spacing,
  tabularNums,
  typography,
  useMobileStyles,
} from "../ui/theme.ts";
import { type DiffHunk, type DiffPreview, numberedLines } from "./diff-parser.ts";

type Anchor = Pick<DiffLineComment, "path" | "side" | "line">;
interface DiffViewerProps {
  comment?: ((line: number, body: string, anchor?: Anchor) => boolean) | undefined;
  artifactHash: string;
  artifactName: string;
  isDiff: boolean;
  loadDiff: (hash: string) => Promise<Result<DiffPreview>>;
  onDiffViewed: (artifactHash: string) => void;
}

export function DiffViewer({
  artifactHash,
  artifactName,
  isDiff,
  loadDiff,
  onDiffViewed,
  comment,
}: DiffViewerProps) {
  const { styles } = useMobileStyles(reviewStyles);
  const [expanded, setExpanded] = useState(false);
  const label = isDiff ? "Diff" : "Artifact";
  return (
    <View style={styles.card}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        onPress={() => setExpanded(!expanded)}
        style={styles.row}
      >
        <Text {...dynamicTypeProps("subheading")} style={styles.heading}>
          {expanded ? label : `Open ${label.toLowerCase()}`} · {artifactName}
        </Text>
        <Text {...dynamicTypeProps("label")} style={styles.action}>
          {expanded ? "Hide" : "Show"}
        </Text>
      </Pressable>
      {expanded && (
        <Preview
          artifactHash={artifactHash}
          loadDiff={loadDiff}
          onDiffViewed={onDiffViewed}
          comment={comment}
        />
      )}
    </View>
  );
}

function Preview({
  artifactHash,
  loadDiff,
  onDiffViewed,
  comment,
}: Omit<DiffViewerProps, "artifactName" | "isDiff">) {
  const { colors, styles } = useMobileStyles(reviewStyles);
  const [preview, setPreview] = useState<DiffPreview>();
  const [error, setError] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  const [wrap, setWrap] = useState(true);
  const [selected, setSelected] = useState(0);
  const [target, setTarget] = useState<{ line: number; anchor?: Anchor }>();
  const [body, setBody] = useState("");
  const [invalid, setInvalid] = useState(false);
  const file = preview?.files[selected];
  const annotate =
    comment && !preview?.truncated
      ? (line: number, anchor?: Anchor) => {
          setBody("");
          setInvalid(false);
          setTarget({ line, ...(anchor ? { anchor } : {}) });
        }
      : undefined;

  // biome-ignore lint/correctness/useExhaustiveDependencies: Retry fetches the same hash again.
  useEffect(() => {
    let active = true;
    void loadDiff(artifactHash)
      .then((result) => {
        if (!active) return;
        if (result.ok) setPreview(result.value);
        else setError(result.error.message);
      })
      .catch(() => {
        if (active) setError("Could not load artifact preview.");
      });
    return () => {
      active = false;
    };
  }, [artifactHash, loadDiff, attempt]);

  useEffect(() => {
    if (preview && !preview.truncated) onDiffViewed(artifactHash);
  }, [preview, onDiffViewed, artifactHash]);

  if (error)
    return (
      <View style={styles.content}>
        <Text
          {...dynamicTypeProps("callout")}
          accessibilityRole="alert"
          accessibilityLiveRegion="polite"
          style={styles.error}
        >
          {error}
        </Text>
        <Pressable
          accessibilityRole="button"
          style={styles.row}
          onPress={() => {
            setError(undefined);
            setAttempt(attempt + 1);
          }}
        >
          <Text {...dynamicTypeProps("label")} style={styles.action}>
            Retry preview
          </Text>
        </Pressable>
      </View>
    );
  if (!preview)
    return (
      <ActivityIndicator
        color={colors.accent}
        style={styles.loading}
        accessibilityLabel="Loading artifact preview"
      />
    );

  return (
    <View style={styles.content}>
      {preview.truncated && <StatusPill status="waiting" label="Preview truncated" compact />}
      <Pressable
        accessibilityRole="switch"
        accessibilityState={{ checked: wrap }}
        onPress={() => setWrap(!wrap)}
        style={styles.control}
      >
        <Text {...dynamicTypeProps("label")} style={styles.action}>
          Wrap lines · {wrap ? "On" : "Off"}
        </Text>
      </Pressable>
      {annotate && <Text style={styles.muted}>Tap a line to add a review comment.</Text>}
      {file ? (
        <>
          <ScrollView horizontal showsHorizontalScrollIndicator={false}>
            {preview.files.map((item, index) => (
              <Pressable
                // biome-ignore lint/suspicious/noArrayIndexKey: Paths may repeat in an immutable artifact.
                key={index}
                accessibilityRole="tab"
                accessibilityState={{ selected: index === selected }}
                onPress={() => setSelected(index)}
                style={[styles.row, index === selected && { backgroundColor: colors.selectedBg }]}
              >
                <Text style={styles.action}>{item.path}</Text>
                <Text style={[styles.pill, tabularNums, styles.added]}>+{item.additions}</Text>
                <Text style={[styles.pill, tabularNums, styles.removed]}>−{item.deletions}</Text>
              </Pressable>
            ))}
          </ScrollView>
          <View style={styles.file}>
            <Text style={[styles.path, styles.notice]}>{file.path}</Text>
            {!!file.meta?.length && <Text style={styles.muted}>{file.meta.join("\n")}</Text>}
            {file.hunks.map((hunk, index) => (
              <HunkSection
                // biome-ignore lint/suspicious/noArrayIndexKey: Immutable hunks may repeat.
                key={`${selected}-${index}`}
                path={file.path}
                hunk={hunk}
                wrap={wrap}
                annotate={annotate}
              />
            ))}
            {!file.hunks.length && (
              <Text style={styles.muted}>No line changes in this preview.</Text>
            )}
          </View>
        </>
      ) : preview.text ? (
        <CodeBlock wrap={wrap}>
          {annotate ? (
            preview.text.split("\n").map((line, i) => (
              <Pressable
                // biome-ignore lint/suspicious/noArrayIndexKey: Line numbers anchor comments on this revision.
                key={i}
                accessibilityRole="button"
                onPress={() => annotate(i + 1)}
                style={styles.line}
              >
                <Text style={styles.code}>
                  {i + 1} {line}
                </Text>
              </Pressable>
            ))
          ) : (
            <Text style={styles.code} selectable>
              {preview.text}
            </Text>
          )}
        </CodeBlock>
      ) : (
        <Text style={styles.muted}>This artifact is empty.</Text>
      )}
      {target && (
        <NativeSheet
          visible
          title="Add comment"
          subtitle={
            target.anchor
              ? [target.anchor.path, target.anchor.side, target.line].join(" · ")
              : `Plan line ${target.line}`
          }
          onClose={() => setTarget(undefined)}
        >
          <TextInput
            multiline
            autoFocus
            maxLength={4000}
            accessibilityLabel="Line comment"
            style={[styles.codeBlock, styles.code, { minHeight: 100 }]}
            value={body}
            onChangeText={setBody}
          />
          {invalid && (
            <Text accessibilityRole="alert" style={styles.error}>
              Cannot add this comment. Check the revision and the 100 comment limit.
            </Text>
          )}
          <Button
            label="Add to review"
            disabled={!body.trim()}
            onPress={() => {
              if (comment?.(target.line, body.trim(), target.anchor)) setTarget(undefined);
              else setInvalid(true);
            }}
          />
        </NativeSheet>
      )}
    </View>
  );
}

function HunkSection({
  path,
  hunk,
  wrap,
  annotate,
}: {
  path: string;
  hunk: DiffHunk;
  wrap: boolean;
  annotate: ((line: number, anchor: Anchor) => void) | undefined;
}) {
  const { styles } = useMobileStyles(reviewStyles);
  const [expanded, setExpanded] = useState(true);
  const summary = hunk.header
    .replace(/^@@ -([\d,]+) \+([\d,]+) @@\s*/, "old lines $1, new lines $2. ")
    .trim();
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${expanded ? "Hide" : "Show"} hunk in ${path}, ${summary}`}
        accessibilityState={{ expanded }}
        style={styles.hunk}
        onPress={() => setExpanded(!expanded)}
      >
        <Text {...dynamicTypeProps("monoSmall")} style={styles.hunkHeader}>
          {hunk.header}
        </Text>
      </Pressable>
      {expanded && (
        <CodeBlock wrap={wrap}>
          {numberedLines(hunk).map(({ text, side, line }, index) => {
            const onPress =
              annotate && line && side ? () => annotate(line, { path, side, line }) : undefined;
            return (
              <Pressable
                // biome-ignore lint/suspicious/noArrayIndexKey: An immutable hunk can repeat lines.
                key={index}
                accessibilityRole={onPress ? "button" : "text"}
                disabled={!onPress}
                onPress={onPress}
                style={[
                  onPress && styles.line,
                  text.startsWith("+")
                    ? styles.added
                    : text.startsWith("-")
                      ? styles.removed
                      : undefined,
                ]}
              >
                <Text
                  {...dynamicTypeProps("mono")}
                  selectable={!onPress}
                  style={[
                    styles.code,
                    text.startsWith("+")
                      ? styles.added
                      : text.startsWith("-")
                        ? styles.removed
                        : undefined,
                  ]}
                >
                  {line ?? " "} {text}
                </Text>
              </Pressable>
            );
          })}
        </CodeBlock>
      )}
    </View>
  );
}

function CodeBlock({ wrap, children }: PropsWithChildren<{ wrap: boolean }>) {
  const { styles } = useMobileStyles(reviewStyles);
  return wrap ? (
    <View style={styles.codeBlock}>{children}</View>
  ) : (
    <ScrollView
      horizontal
      nestedScrollEnabled
      contentContainerStyle={[styles.codeBlock, { flexDirection: "column" }]}
    >
      {children}
    </ScrollView>
  );
}

const reviewStyles = createMobileStyles((colors) =>
  StyleSheet.create({
    card: {
      backgroundColor: colors.surface,
      borderColor: colors.border,
      borderWidth: 1,
      borderRadius: radii.mobile.xl,
      overflow: "hidden",
    },
    row: {
      minHeight: minTouchTarget,
      paddingHorizontal: spacing[12],
      paddingVertical: spacing[8],
      flexDirection: "row",
      alignItems: "center",
      gap: spacing[8],
    },
    heading: { ...typography.subheading, color: colors.ink, flex: 1 },
    content: { paddingHorizontal: spacing[12], paddingBottom: spacing[12], gap: spacing[8] },
    control: {
      minHeight: minTouchTarget,
      justifyContent: "center",
      alignSelf: "flex-start",
      paddingHorizontal: spacing[4],
    },
    action: { ...typography.label, color: colors.accent },
    muted: { ...typography.caption, color: colors.muted },
    error: { ...typography.callout, color: colors.status.fail.fg },
    loading: { padding: spacing[16] },
    file: {
      borderWidth: 1,
      borderRadius: radii.mobile.lg,
      borderColor: colors.border,
      overflow: "hidden",
    },
    path: {
      flex: 1,
      color: colors.ink,
      fontSize: 13,
      fontWeight: "600",
      ...(monoFontFamily ? { fontFamily: monoFontFamily } : {}),
    },
    pill: {
      borderRadius: radii.mobile.sm,
      paddingHorizontal: spacing[6],
      paddingVertical: 2,
      fontWeight: "700",
      overflow: "hidden",
    },
    hunk: {
      minHeight: minTouchTarget,
      justifyContent: "center",
      paddingHorizontal: spacing[12],
      paddingVertical: spacing[8],
      backgroundColor: colors.status.running.bg,
    },
    hunkHeader: {
      ...typography.monoSmall,
      color: colors.status.running.fg,
    },
    line: { minHeight: minTouchTarget, justifyContent: "center" },
    codeBlock: { backgroundColor: colors.sunken, padding: spacing[12] },
    code: {
      ...typography.mono,
      color: colors.ink,
    },
    added: { backgroundColor: colors.diff.diffAddBg, color: colors.diff.diffAddFg },
    removed: { backgroundColor: colors.diff.diffDelBg, color: colors.diff.diffDelFg },
    notice: { padding: spacing[12] },
  }),
);
