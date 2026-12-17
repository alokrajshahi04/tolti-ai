import React from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import LocalRoomPreview from "./views/LocalRoomPreview";

createRoot(document.getElementById("root")!).render(
  location.pathname === "/local-room" ? <LocalRoomPreview /> : <App />,
);
