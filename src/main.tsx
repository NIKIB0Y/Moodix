import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource-variable/inter";
import "./design/halo.css";
import "./design/liquid-glass.css";
import "./design/app.css";
import { StoreProvider } from "./store/store";
import { AnalyticsProvider } from "./store/analytics";
import { App } from "./App";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <StoreProvider>
      <AnalyticsProvider>
        <App />
      </AnalyticsProvider>
    </StoreProvider>
  </StrictMode>,
);
