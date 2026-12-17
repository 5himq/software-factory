import { StyleSheet, View } from "react-native";

export type TabIconName =
  | "inbox"
  | "sessions"
  | "runs"
  | "insights"
  | "control"
  | "chevron"
  | "plus"
  | "lock"
  | "bell"
  | "shield"
  | "terminal"
  | "refresh"
  | "qr"
  | "trash";

export interface TabIconProps {
  name: TabIconName;
  size?: number;
  color: string;
  focused?: boolean;
}

/**
 * Crisp geometric SF-Symbol-inspired icon set rendered with pure React Native
 * primitives (zero external icon-font or SVG dependencies).
 */
export function TabIcon({ name, size = 22, color, focused = false }: TabIconProps) {
  const stroke = Math.max(1.75, Math.round(size * (focused ? 0.1 : 0.085) * 2) / 2);
  const fill = focused ? color : "transparent";

  switch (name) {
    case "inbox":
      return (
        <View style={[styles.box, { width: size, height: size }]} accessible={false}>
          <View
            style={{
              width: size * 0.82,
              height: size * 0.68,
              borderRadius: size * 0.18,
              borderWidth: stroke,
              borderColor: color,
              backgroundColor: focused ? `${color}22` : "transparent",
              justifyContent: "flex-end",
              alignItems: "center",
              overflow: "hidden",
            }}
          >
            <View
              style={{
                width: "100%",
                height: size * 0.28,
                borderTopWidth: stroke,
                borderColor: color,
                backgroundColor: fill,
                alignItems: "center",
              }}
            >
              <View
                style={{
                  width: size * 0.28,
                  height: stroke * 1.4,
                  borderBottomLeftRadius: stroke,
                  borderBottomRightRadius: stroke,
                  backgroundColor: focused ? "#FFFFFF" : color,
                  marginTop: -stroke * 0.4,
                }}
              />
            </View>
          </View>
        </View>
      );

    case "sessions":
      return (
        <View style={[styles.box, { width: size, height: size }]} accessible={false}>
          <View
            style={{
              width: size * 0.82,
              height: size * 0.82,
              borderRadius: size * 0.41,
              borderWidth: stroke,
              borderColor: color,
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <View
              style={{
                width: size * 0.46,
                height: size * 0.46,
                borderRadius: size * 0.23,
                borderWidth: stroke,
                borderColor: color,
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <View
                style={{
                  width: size * 0.18,
                  height: size * 0.18,
                  borderRadius: size * 0.09,
                  backgroundColor: color,
                }}
              />
            </View>
          </View>
        </View>
      );

    case "runs":
      return (
        <View
          style={[styles.box, { width: size, height: size, gap: size * 0.12 }]}
          accessible={false}
        >
          {[0.82, 0.82, 0.82].map((ratio, idx) => (
            <View
              // biome-ignore lint/suspicious/noArrayIndexKey: Fixed 3-row static icon geometry.
              key={idx}
              style={{
                width: size * ratio,
                flexDirection: "row",
                alignItems: "center",
                gap: size * 0.12,
              }}
            >
              <View
                style={{
                  width: size * 0.18,
                  height: size * 0.18,
                  borderRadius: size * 0.09,
                  borderWidth: stroke * 0.85,
                  borderColor: color,
                  backgroundColor: focused || idx === 0 ? color : "transparent",
                }}
              />
              <View
                style={{
                  flex: 1,
                  height: stroke,
                  borderRadius: stroke,
                  backgroundColor: color,
                }}
              />
            </View>
          ))}
        </View>
      );

    case "insights":
      return (
        <View
          style={[
            styles.box,
            {
              width: size,
              height: size,
              flexDirection: "row",
              alignItems: "flex-end",
              justifyContent: "center",
              gap: size * 0.11,
              paddingBottom: size * 0.12,
            },
          ]}
          accessible={false}
        >
          {[0.38, 0.68, 0.52].map((heightRatio, idx) => (
            <View
              // biome-ignore lint/suspicious/noArrayIndexKey: Fixed 3-bar static icon geometry.
              key={idx}
              style={{
                width: size * 0.19,
                height: size * heightRatio,
                borderRadius: size * 0.06,
                borderWidth: stroke * 0.85,
                borderColor: color,
                backgroundColor: focused ? color : "transparent",
              }}
            />
          ))}
        </View>
      );

    case "control":
      return (
        <View
          style={[styles.box, { width: size, height: size, gap: size * 0.18 }]}
          accessible={false}
        >
          {[0.25, 0.62].map((knobOffset, idx) => (
            <View
              // biome-ignore lint/suspicious/noArrayIndexKey: Fixed 2-slider static icon geometry.
              key={idx}
              style={{
                width: size * 0.82,
                height: size * 0.24,
                justifyContent: "center",
              }}
            >
              <View
                style={{
                  width: "100%",
                  height: stroke,
                  borderRadius: stroke,
                  backgroundColor: color,
                }}
              />
              <View
                style={{
                  position: "absolute",
                  left: size * 0.82 * knobOffset - size * 0.12,
                  width: size * 0.24,
                  height: size * 0.24,
                  borderRadius: size * 0.12,
                  borderWidth: stroke,
                  borderColor: color,
                  backgroundColor: focused ? color : "transparent",
                }}
              />
            </View>
          ))}
        </View>
      );

    case "chevron":
      return (
        <View style={[styles.box, { width: size, height: size }]} accessible={false}>
          <View
            style={{
              width: size * 0.36,
              height: size * 0.36,
              borderTopWidth: stroke,
              borderRightWidth: stroke,
              borderColor: color,
              transform: [{ rotate: "45deg" }, { translateX: -size * 0.06 }],
            }}
          />
        </View>
      );

    case "plus":
      return (
        <View style={[styles.box, { width: size, height: size }]} accessible={false}>
          <View
            style={{
              position: "absolute",
              width: size * 0.68,
              height: stroke,
              borderRadius: stroke,
              backgroundColor: color,
            }}
          />
          <View
            style={{
              position: "absolute",
              width: stroke,
              height: size * 0.68,
              borderRadius: stroke,
              backgroundColor: color,
            }}
          />
        </View>
      );

    case "lock":
      return (
        <View style={[styles.box, { width: size, height: size }]} accessible={false}>
          <View
            style={{
              width: size * 0.42,
              height: size * 0.32,
              borderTopLeftRadius: size * 0.21,
              borderTopRightRadius: size * 0.21,
              borderWidth: stroke,
              borderBottomWidth: 0,
              borderColor: color,
              marginBottom: -stroke * 0.4,
            }}
          />
          <View
            style={{
              width: size * 0.66,
              height: size * 0.48,
              borderRadius: size * 0.12,
              borderWidth: stroke,
              borderColor: color,
              backgroundColor: fill,
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <View
              style={{
                width: stroke * 1.2,
                height: size * 0.14,
                borderRadius: stroke,
                backgroundColor: focused ? "#FFFFFF" : color,
              }}
            />
          </View>
        </View>
      );

    case "bell":
      return (
        <View style={[styles.box, { width: size, height: size }]} accessible={false}>
          <View
            style={{
              width: size * 0.6,
              height: size * 0.56,
              borderTopLeftRadius: size * 0.3,
              borderTopRightRadius: size * 0.3,
              borderWidth: stroke,
              borderColor: color,
              backgroundColor: fill,
            }}
          />
          <View
            style={{
              width: size * 0.76,
              height: stroke,
              borderRadius: stroke,
              backgroundColor: color,
              marginTop: -stroke * 0.5,
            }}
          />
          <View
            style={{
              width: size * 0.2,
              height: size * 0.12,
              borderBottomLeftRadius: size * 0.1,
              borderBottomRightRadius: size * 0.1,
              backgroundColor: color,
              marginTop: 1,
            }}
          />
        </View>
      );

    case "shield":
      return (
        <View style={[styles.box, { width: size, height: size }]} accessible={false}>
          <View
            style={{
              width: size * 0.68,
              height: size * 0.76,
              borderTopLeftRadius: size * 0.12,
              borderTopRightRadius: size * 0.12,
              borderBottomLeftRadius: size * 0.34,
              borderBottomRightRadius: size * 0.34,
              borderWidth: stroke,
              borderColor: color,
              backgroundColor: fill,
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <View
              style={{
                width: size * 0.24,
                height: size * 0.14,
                borderLeftWidth: stroke,
                borderBottomWidth: stroke,
                borderColor: focused ? "#FFFFFF" : color,
                transform: [{ rotate: "-45deg" }, { translateY: -size * 0.03 }],
              }}
            />
          </View>
        </View>
      );

    case "terminal":
      return (
        <View style={[styles.box, { width: size, height: size }]} accessible={false}>
          <View
            style={{
              width: size * 0.84,
              height: size * 0.68,
              borderRadius: size * 0.14,
              borderWidth: stroke,
              borderColor: color,
              flexDirection: "row",
              alignItems: "center",
              paddingHorizontal: size * 0.14,
              gap: size * 0.08,
            }}
          >
            <View
              style={{
                width: size * 0.2,
                height: size * 0.2,
                borderTopWidth: stroke,
                borderRightWidth: stroke,
                borderColor: color,
                transform: [{ rotate: "45deg" }],
              }}
            />
            <View
              style={{
                width: size * 0.24,
                height: stroke,
                borderRadius: stroke,
                backgroundColor: color,
                marginTop: size * 0.14,
              }}
            />
          </View>
        </View>
      );

    case "refresh":
      return (
        <View style={[styles.box, { width: size, height: size }]} accessible={false}>
          <View
            style={{
              width: size * 0.72,
              height: size * 0.72,
              borderRadius: size * 0.36,
              borderWidth: stroke,
              borderColor: color,
              borderRightColor: "transparent",
              transform: [{ rotate: "-35deg" }],
            }}
          />
          <View
            style={{
              position: "absolute",
              top: size * 0.14,
              right: size * 0.16,
              width: size * 0.22,
              height: size * 0.22,
              borderTopWidth: stroke,
              borderRightWidth: stroke,
              borderColor: color,
              transform: [{ rotate: "15deg" }],
            }}
          />
        </View>
      );

    case "qr":
      return (
        <View
          style={[
            styles.box,
            {
              width: size,
              height: size,
              flexDirection: "row",
              flexWrap: "wrap",
              padding: size * 0.1,
              gap: size * 0.12,
            },
          ]}
          accessible={false}
        >
          {[0, 1, 2, 3].map((quad) => (
            <View
              key={quad}
              style={{
                width: size * 0.32,
                height: size * 0.32,
                borderRadius: size * 0.05,
                borderWidth: stroke * 0.9,
                borderColor: color,
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              {quad !== 3 && (
                <View
                  style={{
                    width: size * 0.11,
                    height: size * 0.11,
                    backgroundColor: color,
                  }}
                />
              )}
            </View>
          ))}
        </View>
      );

    case "trash":
      return (
        <View style={[styles.box, { width: size, height: size }]} accessible={false}>
          <View
            style={{
              width: size * 0.28,
              height: stroke,
              borderRadius: stroke,
              backgroundColor: color,
              marginBottom: 1.5,
            }}
          />
          <View
            style={{
              width: size * 0.74,
              height: stroke,
              borderRadius: stroke,
              backgroundColor: color,
              marginBottom: 1.5,
            }}
          />
          <View
            style={{
              width: size * 0.56,
              height: size * 0.54,
              borderBottomLeftRadius: size * 0.1,
              borderBottomRightRadius: size * 0.1,
              borderWidth: stroke,
              borderTopWidth: 0,
              borderColor: color,
              flexDirection: "row",
              justifyContent: "space-evenly",
              alignItems: "center",
            }}
          >
            <View style={{ width: stroke * 0.85, height: size * 0.28, backgroundColor: color }} />
            <View style={{ width: stroke * 0.85, height: size * 0.28, backgroundColor: color }} />
          </View>
        </View>
      );
  }
}

const styles = StyleSheet.create({
  box: {
    alignItems: "center",
    justifyContent: "center",
  },
});
