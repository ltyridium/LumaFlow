import { createApp } from "vue"
import App from "./App.vue"
import {fail} from "./stores/studio"
import "./style.css"
const app=createApp(App)
app.config.errorHandler=fail
window.addEventListener("unhandledrejection",e=>fail(e.reason))
app.mount("#app")
