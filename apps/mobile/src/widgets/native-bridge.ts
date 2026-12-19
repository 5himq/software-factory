import Constants from "expo-constants";
import { Platform } from "react-native";
import { loadAgentRailWidgetBridge } from "../../modules/widget-bridge/src/index.ts";
import { createWidgetBridge } from "./controller.ts";

const appGroup = String(Constants.expoConfig?.extra?.appGroupIdentifier ?? "");
const iosWidgets = Constants.expoConfig?.extra?.iosWidgets === true;
const native = Platform.OS === "ios" && iosWidgets && appGroup ? loadAgentRailWidgetBridge() : null;

/** A no-op on Android, on the web, in Expo Go and in builds without the module. */
export const widgetBridge = createWidgetBridge(native, appGroup);

/** True when this build ships the widget extension, so live data is worth fetching. */
export const widgetsEnabled = native !== null && iosWidgets;
