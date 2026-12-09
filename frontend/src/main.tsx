import React from "react";
import ReactDOM from "react-dom/client";
import { AuthProvider } from "./context/AuthContext";
import { SocketProvider } from "./context/SocketContext";
import { E2eeProvider } from "./context/E2eeContext";
import { AppContent } from "./App";
import { registerAppServiceWorker } from "./utils/notifications";
import "./index.css";

registerAppServiceWorker();

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <AuthProvider>
      <SocketProvider>
        <E2eeProvider>
          <AppContent />
        </E2eeProvider>
      </SocketProvider>
    </AuthProvider>
  </React.StrictMode>
);
