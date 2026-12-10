import "./site.js";
import { createApp, h, onUnmounted, ref } from "vue";
import { createVuetify } from "vuetify";
import { VAvatar, VBtn, VCard, VCardActions, VCardText, VCardTitle, VDialog, VIcon, VList, VListItem, VMenu, VProgressCircular, VSpacer, VTextField } from "vuetify/components";
import { aliases, mdi } from "vuetify/iconsets/mdi";
import "vuetify/styles";
import "@mdi/font/css/materialdesignicons.css";
import RabiAccountDockContent from "../ribiwebgui/src/components/RabiAccountDockContent.vue";

const accountMount = document.getElementById("site-account");
const supportsAccount = location.hostname === "rabiroute.cottongame.com" || ["localhost", "127.0.0.1"].includes(location.hostname);

if (accountMount && supportsAccount) {
  const vuetify = createVuetify({
    components: { VAvatar, VBtn, VCard, VCardActions, VCardText, VCardTitle, VDialog, VIcon, VList, VListItem, VMenu, VProgressCircular, VSpacer, VTextField },
    icons: { defaultSet: "mdi", aliases, sets: { mdi } },
    theme: {
      defaultTheme: "rabiSite",
      themes: { rabiSite: { dark: true, colors: { surface: "#19242e", primary: "#88edef", secondary: "#43d4d7", error: "#fda4af" } } },
    },
  });
  const app = createApp({
    setup() {
      const language = ref(document.documentElement.lang);
      const observer = new MutationObserver(() => { language.value = document.documentElement.lang; });
      observer.observe(document.documentElement, { attributes: true, attributeFilter: ["lang"] });
      onUnmounted(() => observer.disconnect());
      return () => h(RabiAccountDockContent, { endpoint: "/api/rabilink/site-account", website: true, language: language.value });
    },
  });
  app.use(vuetify).mount(accountMount);
}
