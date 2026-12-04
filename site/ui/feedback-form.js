// The Feedback dialog. Messages go to the site owner's inbox through Web3Forms;
// its access key is public by design (it can only email the owner).

/** Sends feedback as an email to the site owner. */
export class FeedbackSender {
  static ENDPOINT = "https://api.web3forms.com/submit";
  static ACCESS_KEY = "0a3bb402-082c-4525-8c8e-a3c6239a8a1d";
  static MAX_LENGTH = 1500;

  static configured() {
    return FeedbackSender.ACCESS_KEY.length > 0;
  }

  /** Returns {ok, reason}. A filled honeypot means a bot: pretend it worked. */
  static async send({ kind, message, email, botcheck }, fetcher = fetch) {
    const text = String(message || "").trim().slice(0, FeedbackSender.MAX_LENGTH);
    if (!text) return { ok: false, reason: "Write something first." };
    if (botcheck) return { ok: true };
    const body = {
      access_key: FeedbackSender.ACCESS_KEY,
      subject: `Agent Porter feedback: ${kind}`,
      from_name: "Agent Porter site",
      kind,
      message: text,
    };
    const reply = String(email || "").trim();
    if (reply) body.email = reply;
    try {
      const response = await fetcher(FeedbackSender.ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(body),
      });
      const result = await response.json().catch(() => ({}));
      return response.ok && result.success ? { ok: true } : { ok: false, reason: "Sending failed. Please try again in a minute." };
    } catch {
      return { ok: false, reason: "No connection. Please try again." };
    }
  }
}

/** Opens, validates and submits the feedback form. */
export class FeedbackForm {
  constructor($, toast) {
    this.$ = $;
    this.toast = toast;
    this.dialog = $("feedback-dialog");
  }

  wire() {
    const ready = FeedbackSender.configured();
    this.$("open-feedback").hidden = !ready;
    this.$("footer-feedback").hidden = !ready;
    if (!ready) return;
    const open = () => {
      this.status("");
      this.dialog.showModal();
      this.$("feedback-text").focus();
    };
    this.$("open-feedback").addEventListener("click", open);
    this.$("footer-feedback").addEventListener("click", open);
    this.$("feedback-cancel").addEventListener("click", () => this.dialog.close());
    this.$("feedback-form").addEventListener("submit", (event) => {
      event.preventDefault();
      this.submit();
    });
  }

  async submit() {
    const text = this.$("feedback-text");
    const send = this.$("feedback-send");
    if (!text.value.trim()) {
      this.status("Write something first.");
      text.focus();
      return;
    }
    send.disabled = true;
    this.status("Sending...");
    const result = await FeedbackSender.send({
      kind: this.$("feedback-kind").value,
      message: text.value,
      email: this.$("feedback-email").value,
      botcheck: this.$("feedback-botcheck").checked,
    });
    send.disabled = false;
    if (!result.ok) {
      this.status(result.reason);
      return;
    }
    this.$("feedback-form").reset();
    this.dialog.close();
    this.toast.show("Thanks! Your feedback was sent.");
  }

  status(message) {
    this.$("feedback-status").textContent = message;
  }
}
