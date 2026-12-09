import { createRoot } from "react-dom/client";
import App from "./App";
import { initApi } from "./lib/api";
import "./styles/tokens.css";
import "./styles/app.css";

// StrictMode 는 쓰지 않는다: 창 이벤트(닫기 · 끌어 놓기)를 한 번만 등록하는 효과가 개발 중에 두 번 돌면 저장 확인이 두 번 뜬다.
await initApi();
createRoot(document.getElementById("root")!).render(<App />);
