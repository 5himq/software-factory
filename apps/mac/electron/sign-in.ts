/** The hosted sign-in sheet. The password goes to the main process and nowhere else. */
type SignInApi = {
  submit(form: {
    origin: string;
    email: string;
    password: string;
  }): Promise<{ ok: true } | { ok: false; error: string }>;
  defaults(): Promise<{ origin: string; email: string }>;
};

const api = (window as unknown as { agentrailSignIn: SignInApi }).agentrailSignIn;
const input = (id: string) => document.getElementById(id) as HTMLInputElement;
const status = document.getElementById("status") as HTMLElement;
const submit = document.getElementById("submit") as HTMLButtonElement;

void api.defaults().then(({ origin, email }) => {
  input("origin").value = origin;
  input("email").value = email;
  input(email ? "password" : "email").focus();
});
document.getElementById("cancel")?.addEventListener("click", () => window.close());
document.getElementById("sign-in")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  submit.disabled = true;
  status.className = "muted";
  status.textContent = "Signing in…";
  const result = await api.submit({
    origin: input("origin").value,
    email: input("email").value,
    password: input("password").value,
  });
  input("password").value = "";
  submit.disabled = false;
  status.className = "error";
  // On success the main process closes this sheet.
  status.textContent = result.ok ? "" : result.error;
});
