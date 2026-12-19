import { useEffect, useState } from "react";
import { type AgentrailDesktop, type DesktopState, desktopBridge } from "../workspace/desktop.ts";

/** Desktop app: sign in to a hosted factory from the sidebar, or jump back to one. */
export function DesktopAccount({
  desktop: injectedDesktop,
  initialState,
}: {
  desktop?: AgentrailDesktop;
  initialState?: DesktopState;
}) {
  const desktop = injectedDesktop ?? desktopBridge();
  const [state, setState] = useState<DesktopState | undefined>(initialState);

  useEffect(() => {
    if (!desktop) return;
    let active = true;
    void desktop.state().then(
      (next) => {
        if (active) setState(next);
      },
      () => {},
    );
    const stop = desktop.onState((next) => {
      if (active) setState(next);
    });
    return () => {
      active = false;
      stop();
    };
  }, [desktop]);

  if (!desktop) return null;

  if (state?.hosted.signedIn) {
    return (
      <div className="sf-desktop-auth sf-desktop-auth--signed">
        <div className="sf-desktop-auth__meta">
          <span className="sf-desktop-auth__title">Hosted account</span>
          <span className="sf-desktop-auth__sub">{state.hosted.email ?? "Signed in"}</span>
        </div>
        <div className="sf-desktop-auth__actions">
          {desktop.hosted.switchMode && (
            <button
              type="button"
              className="sf-desktop-auth__action"
              onClick={() => void desktop.hosted.switchMode?.("hosted")}
            >
              Open Hosted
            </button>
          )}
          <button
            type="button"
            className="sf-desktop-auth__action"
            onClick={() => void desktop.hosted.signOut()}
          >
            Sign out
          </button>
        </div>
      </div>
    );
  }

  return (
    <button type="button" className="sf-desktop-auth" onClick={() => void desktop.hosted.signIn()}>
      <span className="sf-desktop-auth__icon" aria-hidden="true">
        <svg
          viewBox="0 0 16 16"
          width="14"
          height="14"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <circle cx="8" cy="5.5" r="2.5" />
          <path d="M3 13c0-2.4 2.1-4 5-4s5 1.6 5 4" />
        </svg>
      </span>
      <span className="sf-desktop-auth__meta">
        <span className="sf-desktop-auth__title">Sign in</span>
        <span className="sf-desktop-auth__sub">Connect to Hosted</span>
      </span>
    </button>
  );
}
