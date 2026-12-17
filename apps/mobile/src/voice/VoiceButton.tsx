import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Text, View } from "react-native";
import { Button } from "../ui/components/index.ts";
import { dynamicTypeProps, useMobileTheme } from "../ui/theme.ts";
import { createVoiceController, type VoiceCaptureAdapter } from "./controller.ts";

/** The dictation button and its status line. The transcript goes to the composer, not the agent. */
export function VoiceButton({
  adapters,
  onTranscript,
}: {
  adapters: readonly VoiceCaptureAdapter[];
  onTranscript: (text: string) => void;
}) {
  const { styles: base } = useMobileTheme();
  const latest = useRef(onTranscript);
  latest.current = onTranscript;
  const [voice] = useState(() =>
    createVoiceController({ adapters, onTranscript: (text) => latest.current(text) }),
  );
  const state = useSyncExternalStore(voice.subscribe, voice.getSnapshot, voice.getSnapshot);
  // Leaving the screen stops the microphone.
  useEffect(() => () => voice.cancel(), [voice]);

  const listening = state.status === "listening";
  const line =
    state.error ??
    (state.status === "requesting_permission"
      ? "Asking for permission…"
      : state.status === "transcribing"
        ? "Transcribing…"
        : state.partial || (listening ? "Listening…" : ""));

  return (
    <View>
      <Button
        label={listening ? "Stop" : "Dictate"}
        variant={listening ? "destructive" : "secondary"}
        accessibilityLabel={listening ? "Stop dictation" : "Dictate a prompt"}
        onPress={() => void voice.toggle()}
      />
      {line ? (
        <Text
          {...dynamicTypeProps("caption")}
          accessibilityLiveRegion="polite"
          style={state.error ? base.error : base.muted}
        >
          {line}
        </Text>
      ) : null}
    </View>
  );
}
