// "use client";

// import { useEffect, useState } from "react";

// const DEFAULT_PORTAL_ORIGIN = "https://mysuka.web.id";

// function resolvePortalOrigin(rawUrl: string): string {
//   try {
//     const parsed = new URL(rawUrl, DEFAULT_PORTAL_ORIGIN);
//     if (parsed.protocol === "https:" || parsed.protocol === "http:") {
//       return parsed.origin;
//     }
//   } catch {
//     // Abaikan URL tidak valid; fallback ke origin resmi My-SUKA.
//   }
//   return DEFAULT_PORTAL_ORIGIN;
// }

// export interface MysukaNavbarProps {
//   enabled: boolean;
//   portalDashboardUrl: string;
//   userName: string;
//   userRole: string;
//   theme?: "dark" | "light";
//   onReadyChange?: (ready: boolean) => void;
// }

// export function MysukaNavbar({
//   enabled,
//   portalDashboardUrl,
//   userName,
//   userRole,
//   theme = "dark",
//   onReadyChange,
// }: MysukaNavbarProps) {
//   const [ready, setReady] = useState(false);
//   const portalOrigin = resolvePortalOrigin(portalDashboardUrl);

//   useEffect(() => {
//     if (!enabled) {
//       setReady(false);
//       onReadyChange?.(false);
//       return;
//     }

//     if (typeof window === "undefined" || !("customElements" in window)) {
//       setReady(false);
//       onReadyChange?.(false);
//       return;
//     }

//     if (window.customElements.get("superapp-navbar")) {
//       setReady(true);
//       onReadyChange?.(true);
//       return;
//     }

//     let cancelled = false;
//     const scriptSrc = `${portalOrigin}/assets/superapp-navbar.js`;

//     let script = document.querySelector<HTMLScriptElement>(
//       'script[data-mysuka-navbar-script="true"]',
//     );

//     if (script && script.src !== scriptSrc && script.dataset.mysukaNavbarFailed === "true") {
//       script.remove();
//       script = null;
//     }

//     if (script?.dataset.mysukaNavbarFailed === "true") {
//       setReady(false);
//       onReadyChange?.(false);
//       return;
//     }

//     const markReady = () => {
//       if (cancelled) return;
//       setReady(true);
//       onReadyChange?.(true);
//     };

//     const markFailed = () => {
//       if (script) {
//         script.dataset.mysukaNavbarFailed = "true";
//       }
//       if (cancelled) return;
//       setReady(false);
//       onReadyChange?.(false);
//     };

//     window.customElements
//       .whenDefined("superapp-navbar")
//       .then(() => {
//         markReady();
//       })
//       .catch(() => {
//         markFailed();
//       });

//     if (!script) {
//       script = document.createElement("script");
//       script.type = "module";
//       script.async = true;
//       script.src = scriptSrc;
//       script.dataset.mysukaNavbarScript = "true";
//       script.addEventListener("error", markFailed, { once: true });
//       document.head.appendChild(script);
//     } else {
//       script.addEventListener("error", markFailed, { once: true });
//     }

//     return () => {
//       cancelled = true;
//       script?.removeEventListener("error", markFailed);
//     };
//   }, [enabled, portalOrigin, onReadyChange]);

//   if (!enabled || !ready) {
//     return null;
//   }

//   return (
//     <superapp-navbar
//       active-app="siska"
//       theme={theme}
//       auth-source="mysuka"
//       portal-url={portalOrigin}
//       user-name={userName}
//       user-role={userRole}
//     />
//   );
// }
