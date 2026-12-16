import { useRef, useState } from "react";
import { FlatList, Image, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { Button, Card, StatusPill } from "../ui/components/index.ts";
import {
  dynamicTypeProps,
  minTouchTarget,
  radii,
  spacing,
  typography,
  useMobileTheme,
} from "../ui/theme.ts";
import { type ChatCard, type MarkdownBlock, parseMarkdownBlocks } from "./chat.ts";

function EmbeddedImage({ block }: { block: Extract<MarkdownBlock, { kind: "image" }> }) {
  const { colors, styles: base } = useMobileTheme();
  const [shown, setShown] = useState(!block.remote);
  return (
    <View style={[styles.imageCard, { borderColor: colors.border }]}>
      {shown ? (
        <Image
          source={{ uri: block.uri }}
          resizeMode="contain"
          accessibilityLabel={block.alt || "Image from the agent"}
          style={styles.image}
        />
      ) : (
        <>
          <Text {...dynamicTypeProps("caption")} numberOfLines={2} style={base.muted}>
            {block.alt || "Image"} · {block.uri}
          </Text>
          <Button label="Load image" variant="secondary" onPress={() => setShown(true)} />
        </>
      )}
    </View>
  );
}

export function Markdown({ source }: { source: string }) {
  const { colors, styles: base } = useMobileTheme();
  return (
    <View style={styles.markdown}>
      {parseMarkdownBlocks(source).map((block, index) => {
        // Blocks only ever grow at the end, so their position identifies them.
        const key = index;
        switch (block.kind) {
          case "heading":
            return (
              <Text key={key} {...dynamicTypeProps("subheading")} style={base.subheading}>
                {block.text}
              </Text>
            );
          case "code":
            return (
              <ScrollView
                key={key}
                horizontal
                style={[styles.code, { backgroundColor: colors.sunken }]}
              >
                <Text {...dynamicTypeProps("monoSmall")} selectable style={base.mono}>
                  {block.text}
                </Text>
              </ScrollView>
            );
          case "item":
            return (
              <View key={key} style={styles.item}>
                <Text {...dynamicTypeProps("body")} style={base.muted}>
                  {block.marker}
                </Text>
                <Text {...dynamicTypeProps("body")} style={[base.body, base.grow]}>
                  {block.text}
                </Text>
              </View>
            );
          case "quote":
            return (
              <View key={key} style={[styles.quote, { borderColor: colors.borderStrong }]}>
                <Text {...dynamicTypeProps("body")} style={base.muted}>
                  {block.text}
                </Text>
              </View>
            );
          case "image":
            return <EmbeddedImage key={key} block={block} />;
          default:
            return (
              <Text key={key} {...dynamicTypeProps("body")} selectable style={base.body}>
                {block.text}
              </Text>
            );
        }
      })}
    </View>
  );
}

function ToolCard({ card }: { card: Extract<ChatCard, { kind: "tool" }> }) {
  const { colors, styles: base } = useMobileTheme();
  const [open, setOpen] = useState(false);
  return (
    <Card style={styles.card}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={`Tool ${card.name}, ${card.status}`}
        onPress={() => setOpen(!open)}
        style={styles.toolHeader}
      >
        <Text {...dynamicTypeProps("mono")} numberOfLines={1} style={[base.mono, base.grow]}>
          {open ? "▾" : "▸"} {card.name}
        </Text>
        <StatusPill
          status={card.status === "done" ? "pass" : card.status === "failed" ? "fail" : "running"}
          label={card.status}
          compact
        />
      </Pressable>
      {open
        ? [card.input, card.output].filter(Boolean).map((text, index) => (
            <ScrollView
              // biome-ignore lint/suspicious/noArrayIndexKey: input then output.
              key={index}
              nestedScrollEnabled
              style={[styles.toolText, { backgroundColor: colors.sunken }]}
            >
              <Text {...dynamicTypeProps("monoSmall")} selectable style={base.mono}>
                {text}
              </Text>
            </ScrollView>
          ))
        : null}
    </Card>
  );
}

function CardView({ card }: { card: ChatCard }) {
  const { colors, styles: base } = useMobileTheme();
  switch (card.kind) {
    case "message":
      if (card.role === "you") {
        return (
          <Card style={[styles.card, styles.mine, { backgroundColor: colors.selectedBg }]}>
            <Text {...dynamicTypeProps("body")} selectable style={base.body}>
              {card.text}
            </Text>
            {card.queued ? (
              <Text {...dynamicTypeProps("caption")} style={base.muted}>
                Queued for the next turn
              </Text>
            ) : null}
          </Card>
        );
      }
      return (
        <Card style={styles.card}>
          {card.role === "reasoning" ? (
            <Text {...dynamicTypeProps("caption")} style={base.muted}>
              Reasoning
            </Text>
          ) : null}
          <Markdown source={card.text} />
        </Card>
      );
    case "tool":
      return <ToolCard card={card} />;
    case "file":
      return (
        <Text {...dynamicTypeProps("monoSmall")} style={[base.mono, { color: colors.muted }]}>
          {card.change} {card.path}
        </Text>
      );
    case "plan":
      return (
        <Card style={styles.card}>
          <Text {...dynamicTypeProps("label")} style={base.label}>
            Plan
          </Text>
          {card.items.map((item, index) => (
            <Text
              // biome-ignore lint/suspicious/noArrayIndexKey: a plan is replaced whole.
              key={index}
              {...dynamicTypeProps("body")}
              style={item.done ? base.muted : base.body}
            >
              {item.done ? "☑" : "☐"} {item.text}
            </Text>
          ))}
        </Card>
      );
    case "question":
      return (
        <Card style={[styles.card, { borderColor: colors.warning }]}>
          <StatusPill status="waiting" label="Agent asks" compact />
          <Text {...dynamicTypeProps("body")} style={base.body}>
            {card.text}
          </Text>
        </Card>
      );
    case "notice":
      return (
        <Text
          {...dynamicTypeProps("caption")}
          style={card.tone === "error" ? base.error : base.muted}
        >
          {card.text}
        </Text>
      );
  }
}

export function ChatView({
  cards,
  notice,
  preview,
}: {
  cards: readonly ChatCard[];
  notice?: string | undefined;
  /** The end of a desktop terminal, which has no structured events. */
  preview?: string | undefined;
}) {
  const { colors, styles: base } = useMobileTheme();
  const list = useRef<FlatList<ChatCard>>(null);
  return (
    <FlatList
      ref={list}
      data={cards}
      keyExtractor={(card) => card.id}
      contentContainerStyle={styles.list}
      onContentSizeChange={() => list.current?.scrollToEnd({ animated: false })}
      renderItem={({ item }) => <CardView card={item} />}
      ListHeaderComponent={
        notice ? (
          <Text {...dynamicTypeProps("caption")} style={base.muted}>
            {notice}
          </Text>
        ) : undefined
      }
      ListFooterComponent={
        preview ? (
          <Card style={[styles.card, { backgroundColor: colors.sunken }]}>
            <Text {...dynamicTypeProps("caption")} style={base.muted}>
              Latest terminal output
            </Text>
            <Text {...dynamicTypeProps("monoSmall")} selectable style={base.mono}>
              {preview}
            </Text>
          </Card>
        ) : undefined
      }
      ListEmptyComponent={
        !preview ? (
          <Text {...dynamicTypeProps("callout")} style={base.muted}>
            Nothing to show yet.
          </Text>
        ) : undefined
      }
    />
  );
}

const styles = StyleSheet.create({
  list: { padding: spacing[16], gap: spacing[12] },
  card: { gap: spacing[8], padding: spacing[12] },
  mine: { marginLeft: spacing[32] },
  markdown: { gap: spacing[8] },
  code: { borderRadius: radii.mobile.md, padding: spacing[8] },
  item: { flexDirection: "row", gap: spacing[8] },
  quote: { borderLeftWidth: 3, paddingLeft: spacing[8] },
  imageCard: {
    borderWidth: 1,
    borderRadius: radii.mobile.md,
    padding: spacing[8],
    gap: spacing[8],
  },
  image: { width: "100%", height: 220 },
  toolHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing[8],
    minHeight: minTouchTarget,
  },
  toolText: {
    ...typography.monoSmall,
    maxHeight: 200,
    borderRadius: radii.mobile.md,
    padding: spacing[8],
  },
});
