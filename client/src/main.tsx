import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import { App } from "./App"
import "./index.css"
import { IconContext, type IconProps } from "./components/icons"

/** Icons sit beside a label or in a labelled button, so they are never read out. */
const iconDefaults: IconProps = { size: 16, "aria-hidden": true }

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <IconContext.Provider value={iconDefaults}>
      <App />
    </IconContext.Provider>
  </StrictMode>
)
