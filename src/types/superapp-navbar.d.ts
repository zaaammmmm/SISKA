import type { DetailedHTMLProps, HTMLAttributes } from "react";

export interface SuperappNavbarAttributes
  extends DetailedHTMLProps<HTMLAttributes<HTMLElement>, HTMLElement> {
  "active-app"?: string;
  theme?: "dark" | "light" | string;
  "user-name"?: string;
  "user-role"?: string;
  "auth-source"?: "mysuka" | "local" | string;
  "portal-url"?: string;
  "local-logout-url"?: string;
}

declare module "react" {
  namespace JSX {
    interface IntrinsicElements {
      "superapp-navbar": SuperappNavbarAttributes;
    }
  }
}
