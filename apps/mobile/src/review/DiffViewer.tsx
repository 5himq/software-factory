import type { Result } from "@agentrail/sdk";
import { type PropsWithChildren, useEffect, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { StatusPill } from "../ui/components/index.ts";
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
import type { DiffFile, DiffHunk, DiffPreview } from "./diff-parser.ts";

interface DiffViewerProps {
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
        <Preview artifactHash={artifactHash} loadDiff={loadDiff} onDiffViewed={onDiffViewed} />
      )}
    </View>
  );
}

function Preview({
  artifactHash,
  loadDiff,
  onDiffViewed,
}: Omit<DiffViewerProps, "artifactName" | "isDiff">) {
  const { colors, styles } = useMobileStyles(reviewStyles);
  const [preview, setPreview] = useState<DiffPreview>();
  const [error, setError] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  const [wrap, setWrap] = useState(true);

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
      {preview.files.length ? (
        preview.files.map((file, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: File entries in an immutable preview may repeat a path.
          <FileSection key={`${index}-${file.path}`} file={file} wrap={wrap} />
        ))
      ) : preview.text ? (
        <CodeBlock wrap={wrap}>
          <Text {...dynamicTypeProps("mono")} style={styles.code} selectable>
            {preview.text}
          </Text>
        </CodeBlock>
      ) : (
        <Text {...dynamicTypeProps("callout")} style={styles.muted}>
          This artifact is empty.
        </Text>
      )}
    </View>
  );
}

function FileSection({ file, wrap }: { file: DiffFile; wrap: boolean }) {
  const { styles } = useMobileStyles(reviewStyles);
  const [expanded, setExpanded] = useState(false);
  return (
    <View style={styles.file}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        accessibilityLabel={`${file.path}, ${file.additions} additions, ${file.deletions} deletions`}
        style={styles.row}
        onPress={() => setExpanded(!expanded)}
      >
        <Text {...dynamicTypeProps("monoSmall")} style={styles.path}>
          {file.path}
        </Text>
        <Text {...dynamicTypeProps("monoSmall")} style={[styles.pill, tabularNums, styles.added]}>
          +{file.additions}
        </Text>
        <Text {...dynamicTypeProps("monoSmall")} style={[styles.pill, tabularNums, styles.removed]}>
          −{file.deletions}
        </Text>
      </Pressable>
      {expanded && (
        <View>
          {file.meta && file.meta.length > 0 && (
            <View style={styles.hunk}>
              {file.meta.map((entry, index) => (
                <Text
                  // biome-ignore lint/suspicious/noArrayIndexKey: Metadata lines are immutable.
                  key={`${index}-${entry}`}
                  {...dynamicTypeProps("caption")}
                  style={styles.muted}
                >
                  {entry}
                </Text>
              ))}
            </View>
          )}
          {file.hunks.length ? (
            file.hunks.map((hunk, index) => (
              <HunkSection
                // biome-ignore lint/suspicious/noArrayIndexKey: Hunks are immutable and headers may repeat.
                key={`${index}-${hunk.header}`}
                path={file.path}
                hunk={hunk}
                wrap={wrap}
              />
            ))
          ) : !file.meta?.length ? (
            <Text {...dynamicTypeProps("caption")} style={[styles.muted, styles.notice]}>
              No line changes in this preview.
            </Text>
          ) : null}
        </View>
      )}
    </View>
  );
}

function HunkSection({ path, hunk, wrap }: { path: string; hunk: DiffHunk; wrap: boolean }) {
  const { styles } = useMobileStyles(reviewStyles);
  const [expanded, setExpanded] = useState(false);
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
          <Text {...dynamicTypeProps("mono")} style={styles.code} selectable>
            {hunk.lines.map((line, index) => (
              <Text
                // biome-ignore lint/suspicious/noArrayIndexKey: The immutable hunk can contain identical lines.
                key={index}
                style={
                  line.startsWith("+")
                    ? styles.added
                    : line.startsWith("-")
                      ? styles.removed
                      : undefined
                }
              >
                {line}
                {index < hunk.lines.length - 1 ? "\n" : ""}
              </Text>
            ))}
          </Text>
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
    <ScrollView horizontal nestedScrollEnabled contentContainerStyle={styles.codeBlock}>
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
