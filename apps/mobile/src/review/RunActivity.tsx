import type { RunDetailResponse, RunPreviewsResponse } from "@agentrail/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { Button, Card } from "../ui/components/index.ts";
import { tabularNums, useMobileTheme } from "../ui/theme.ts";
import type { MobileReviewRuntime } from "./context.tsx";
import type { ReviewController } from "./controller.ts";
import { decodePreview } from "./diff-parser.ts";
import { browserUrl, canOperate, eventTrace, previewTarget, transcriptTrace } from "./model.ts";

function Waterfall({
  rows,
  ordinal = false,
}: {
  rows: ReturnType<typeof eventTrace>;
  ordinal?: boolean;
}) {
  const { styles, colors } = useMobileTheme();
  const start = rows.reduce((n, r) => Math.min(n, r.start), Infinity);
  const extent = Math.max(1, rows.reduce((n, r) => Math.max(n, r.end), start) - start);
  return rows.length ? (
    rows.map(({ start: from, end, label }, i) => (
      // biome-ignore lint/suspicious/noArrayIndexKey: Each row belongs to an immutable trace.
      <View key={i} style={{ gap: 4 }}>
        <Text style={[styles.callout, tabularNums]}>
          {label} · {ordinal ? `events ${from}–${end}` : `${((end - from) / 1000).toFixed(1)} s`}
        </Text>
        <View style={{ backgroundColor: colors.sunken, borderRadius: 4, overflow: "hidden" }}>
          <View
            style={{
              backgroundColor: colors.accent,
              height: 6,
              borderRadius: 4,
              marginLeft: `${Math.min(99, ((from - start) / extent) * 99)}%`,
              width: `${1 + ((end - from) / extent) * 99}%`,
            }}
          />
        </View>
      </View>
    ))
  ) : (
    <Text style={styles.muted}>No spans recorded.</Text>
  );
}

function Transcript({ hash, runtime }: { hash: string; runtime: MobileReviewRuntime }) {
  const { styles } = useMobileTheme();
  const [rows, setRows] = useState<ReturnType<typeof transcriptTrace>>();
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  async function load() {
    setBusy(true);
    const result = await runtime.client.getBlob(hash);
    if (result.ok) {
      const { text, truncated } = decodePreview(result.value);
      setRows(transcriptTrace(text));
      setNotice(truncated ? "Transcript truncated." : "");
    } else setNotice(result.error.message);
    setBusy(false);
  }
  return (
    <>
      {!!notice && <Text style={styles.muted}>{notice}</Text>}
      {rows ? (
        <Waterfall rows={rows} ordinal />
      ) : (
        <Button
          label="Load turn and tool trace"
          variant="secondary"
          loading={busy}
          onPress={() => void load()}
        />
      )}
    </>
  );
}

type Props = {
  detail: RunDetailResponse;
  runtime: MobileReviewRuntime;
  controller: ReviewController;
};
function Previews({ detail, runtime, controller }: Props) {
  const { styles } = useMobileTheme();
  const { client, openWebUrl } = runtime;
  const { run } = detail;
  const [data, setData] = useState<RunPreviewsResponse>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const version = useRef(0);
  const refresh = useCallback(async () => {
    const current = ++version.current;
    const result = await client.getRunPreviews?.(run.id);
    if (current !== version.current || !result) return;
    if (result.ok) {
      setData(result.value);
      setError("");
    } else if (![403, 404, 501].includes(result.error.status ?? 0)) setError(result.error.message);
  }, [client, run.id]);
  useEffect(() => {
    void refresh();
    return () => {
      version.current++;
    };
  }, [refresh]);
  const operator = canOperate(runtime.role);
  async function change(reviewId?: string) {
    setBusy(true);
    const result = reviewId
      ? await controller.stopPreview(reviewId)
      : await controller.requestPreview();
    if (result.ok) await refresh();
    else setError(result.error.message);
    setBusy(false);
  }
  const reviews = data?.reviews ?? [];
  const previews = (data?.previews ?? run.previews ?? []).filter(
    (p) => !reviews.some((r) => r.url && r.reviewId === p.review?.reviewId),
  );
  if (!data && !previews.length && !error) return null;
  function open(raw?: string) {
    const url = browserUrl(raw);
    return (
      url && (
        <Button
          label="Open in browser"
          variant="secondary"
          onPress={() => void openWebUrl(url).catch(() => setError("Couldn’t open preview."))}
        />
      )
    );
  }
  return (
    <Card>
      <Text style={styles.heading}>Review Previews</Text>
      {previews.map((p) => (
        <View key={p.previewId}>{open(p.url)}</View>
      ))}
      {reviews.map((r) => (
        <View key={r.reviewId} style={{ gap: 8 }}>
          <Text style={styles.callout}>
            {r.stage.id} · {r.state} {r.reason}
          </Text>
          {r.state === "open" && open(r.url)}
          {operator && !["closed", "failed"].includes(r.state) && (
            <Button
              label="Stop preview"
              variant="destructive"
              disabled={busy}
              onPress={() => void change(r.reviewId)}
            />
          )}
        </View>
      ))}
      {!!error && <Text style={styles.error}>{error}</Text>}
      {data && operator && previewTarget(detail) && (
        <Button label="Request preview" disabled={busy} onPress={() => void change()} />
      )}
      <Button
        label="Refresh previews"
        variant="ghost"
        disabled={busy}
        onPress={() => void refresh()}
      />
    </Card>
  );
}

export function RunActivity(props: Props) {
  const { detail, runtime } = props;
  const { styles } = useMobileTheme();
  return (
    <>
      <Previews {...props} />
      <Card>
        <Text style={styles.heading}>Trace Waterfall</Text>
        <Waterfall rows={eventTrace(detail.events)} />
        {detail.transcripts?.map(({ stage, hash }) => (
          <View key={hash + stage.id + stage.attempt} style={{ gap: 8 }}>
            <Text style={styles.subheading}>
              {stage.id} · {stage.branch} attempt {stage.attempt}
            </Text>
            <Transcript hash={hash} runtime={runtime} />
          </View>
        ))}
      </Card>
      {detail.run.fanout && (
        <>
          <Text style={styles.heading}>Parallel Attempts · {detail.run.fanout.stageId}</Text>
          {detail.run.fanout.branches.map((b) => (
            <Card key={b.branch}>
              <Text style={styles.subheading}>
                {b.branch} · {b.state}
              </Text>
              {b.summary && <Text style={styles.body}>{b.summary}</Text>}
              <Text style={[styles.callout, tabularNums]}>
                {b.gates.passed}/{b.gates.total} gates {b.cost && ` · $${b.cost.usd.toFixed(2)}`}{" "}
                {b.score && ` · ${b.score.metric} ${b.score.value}`}
              </Text>
              {b.failedGate && (
                <Text style={styles.error}>
                  {b.failedGate.name} {b.failedGate.detail}
                </Text>
              )}
            </Card>
          ))}
        </>
      )}
    </>
  );
}
