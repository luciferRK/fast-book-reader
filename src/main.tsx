import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Provider } from "react-redux";
import { BrowserRouter } from "react-router-dom";
import "./index.css";
import "./App.css";
import "./styles/epubBase.scss";
import "./styles/epubShared.scss";
import App from "./App.tsx";
import { store } from "./store";
import { hydrateEpubFromIndexedDb } from "./store/epubSlice";

// Hydrate persisted EPUB state (book + last selected chapter) from IndexedDB.
// This runs before the first render so routes like `/reader/:chapterId` can work immediately.
void store.dispatch(hydrateEpubFromIndexedDb());

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Provider store={store}>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </Provider>
  </StrictMode>,
);
