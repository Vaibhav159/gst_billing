import { createRoot } from "react-dom/client";
import App from "./App.tsx";
import "./index.css";
import { reloadWhenRestored } from "./utils/userStorage";

// Back after logout showed no one's bills only where the browser didn't keep the page in its cache (review R4's S-10).
reloadWhenRestored();
createRoot(document.getElementById("root")!).render(<App />);
