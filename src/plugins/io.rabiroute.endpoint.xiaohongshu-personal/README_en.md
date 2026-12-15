[简体中文](README.md) | English

# Xiaohongshu Personal

Add this endpoint in Message services → Add message endpoint → Social platforms. Save a unique alias and link the saved endpoint to a role in Message connectors. Existing business and mini program endpoints keep their original settings.

- Open Sign in and publish. Verify the platform and alias before signing in to post a video or image note. See [publishing prerequisites](../io.rabiroute.manager.social-media/README_en.md).
- For optional inbox forwarding, start the [local bridge](../../../tools/personal-social-bridge/README_en.md) on port 43283. A reference such as MYNAME uses the local variable `RABIROUTE_PERSONAL_XIAOHONGSHU_MYNAME_TOKEN`. For another port set `RABIROUTE_PERSONAL_XIAOHONGSHU_MYNAME_PORT` locally too. Never enter the token in the card.
- Transfer selected messages from the official client. Check and send each queued reply in its original conversation. Reconcile pending deliveries by their original IDs. A connected bridge does not verify platform login. Use a fresh alias for a different account.

Experimental. Automatic inbox scraping and unattended personal replies are unavailable.
