import { terminalPalettes } from "@agentrail/design-tokens";
import { useRef, useState } from "react";
import { FlatList, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { Button } from "../ui/components/index.ts";
import { dynamicTypeProps, monoFontFamily, spacing, useMobileTheme } from "../ui/theme.ts";
import { AccessoryBar } from "./AccessoryBar.tsx";
import { createKeyEncoder, type TerminalKey, type TerminalLine } from "./model.ts";

const mono = monoFontFamily ? { fontFamily: monoFontFamily } : {};

/** The scrollback, in the theme's terminal colours, with its own font size. */
export function TerminalView({
  lines,
  fontSize,
  onFontSize,
}: {
  lines: readonly TerminalLine[];
  fontSize: number;
  onFontSize: (step: 1 | -1) => void;
}) {
  const { mode, styles: base } = useMobileTheme();
  const palette = terminalPalettes[mode];
  const list = useRef<FlatList<TerminalLine>>(null);
  /** Follow new output only while the user is at the bottom. */
  const following = useRef(true);
  const lineStyle = {
    ...mono,
    fontSize,
    lineHeight: Math.round(fontSize * 1.35),
    color: palette.foreground,
  };

  return (
    <View style={[styles.fill, { backgroundColor: palette.background }]}>
      <View style={styles.tools}>
        <Button
          label="−"
          variant="ghost"
          accessibilityLabel="Smaller terminal text"
          onPress={() => onFontSize(-1)}
        />
        <Text {...dynamicTypeProps("caption")} style={base.muted}>
          {fontSize} pt
        </Text>
        <Button
          label="+"
          variant="ghost"
          accessibilityLabel="Larger terminal text"
          onPress={() => onFontSize(1)}
        />
      </View>
      <ScrollView horizontal contentContainerStyle={styles.wide}>
        <FlatList
          ref={list}
          data={lines}
          keyExtractor={(line) => String(line.id)}
          contentContainerStyle={styles.lines}
          initialNumToRender={60}
          windowSize={7}
          scrollEventThrottle={100}
          onScroll={({ nativeEvent }) => {
            const { contentOffset, contentSize, layoutMeasurement } = nativeEvent;
            following.current =
              contentOffset.y + layoutMeasurement.height >= contentSize.height - 40;
          }}
          onContentSizeChange={() => {
            if (following.current) list.current?.scrollToEnd({ animated: false });
          }}
          renderItem={({ item }) => (
            // The size control above sets the text size, so system scaling is off here.
            <Text allowFontScaling={false} selectable style={lineStyle}>
              {item.spans.length === 0
                ? " "
                : item.spans.map((span, index) => (
                    <Text
                      // biome-ignore lint/suspicious/noArrayIndexKey: a line's spans have no identity.
                      key={index}
                      style={{
                        ...(span.color ? { color: span.color } : {}),
                        ...(span.backgroundColor ? { backgroundColor: span.backgroundColor } : {}),
                        ...(span.bold ? { fontWeight: "700" as const } : {}),
                        ...(span.italic ? { fontStyle: "italic" as const } : {}),
                        ...(span.underline ? { textDecorationLine: "underline" as const } : {}),
                        ...(span.dim ? { opacity: 0.6 } : {}),
                      }}
                    >
                      {span.text}
                    </Text>
                  ))}
            </Text>
          )}
        />
      </ScrollView>
    </View>
  );
}

/** Line input plus the accessory keys, for a desktop terminal. */
export function TerminalInput({
  disabled,
  onSend,
}: {
  disabled: boolean;
  onSend: (data: string) => void;
}) {
  const { colors, styles: base } = useMobileTheme();
  const [encoder] = useState(createKeyEncoder);
  const [modifiers, setModifiers] = useState(encoder.modifiers);
  const [text, setText] = useState("");

  function press(key: TerminalKey) {
    const data = encoder.press(key);
    setModifiers(encoder.modifiers());
    if (data !== undefined) onSend(data);
  }

  function change(next: string) {
    const { ctrl, alt } = encoder.modifiers();
    // With a modifier armed, the next character goes out at once instead of into the line.
    if ((ctrl || alt) && next.length === text.length + 1 && next.startsWith(text)) {
      onSend(encoder.type(next.slice(-1)));
      setModifiers(encoder.modifiers());
      return;
    }
    setText(next);
  }

  function submit() {
    onSend(`${text}\r`);
    setText("");
  }

  return (
    <View style={{ backgroundColor: colors.surface }}>
      <AccessoryBar modifiers={modifiers} disabled={disabled} onKey={press} />
      <View style={styles.inputRow}>
        <TextInput
          accessibilityLabel="Terminal input"
          autoCapitalize="none"
          autoCorrect={false}
          editable={!disabled}
          placeholder="Type a command"
          placeholderTextColor={colors.muted}
          returnKeyType="send"
          submitBehavior="submit"
          style={[base.input, base.grow, mono]}
          value={text}
          onChangeText={change}
          onSubmitEditing={submit}
        />
        <Button label="Enter" variant="primary" disabled={disabled} onPress={submit} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  tools: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: spacing[8],
    paddingHorizontal: spacing[8],
  },
  wide: { flexGrow: 1, minWidth: "100%" },
  lines: { paddingHorizontal: spacing[8], paddingBottom: spacing[8] },
  inputRow: { flexDirection: "row", gap: spacing[8], padding: spacing[8] },
});
