import { Navigate, Route, Routes } from "react-router-dom";
import EpubUploadPage from "./pages/EpubUploadPage";
import EpubReaderPage from "./pages/EpubReaderPage";

export default function App() {
  return (
    <Routes>
      <Route path="/" element={<Navigate to="/upload" replace />} />
      <Route path="/upload" element={<EpubUploadPage />} />
      <Route path="/reader" element={<EpubReaderPage />} />
      <Route path="/reader/:chapterId" element={<EpubReaderPage />} />
      <Route path="*" element={<Navigate to="/upload" replace />} />
    </Routes>
  );
}
