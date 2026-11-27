window.createOniwireKlingConnection = function createOniwireKlingConnection({ onChange }){
  let key = "";
  let session = 0;
  const dialog = document.createElement("dialog");
  dialog.className = "klingKeyDialog";
  dialog.setAttribute("aria-labelledby", "klingKeyTitle");
  dialog.innerHTML = `
    <form>
      <h2 id="klingKeyTitle">Connect Kling</h2>
      <p>The key is kept only in this tab's memory. Refreshing or closing the tab signs out. Never share your key in chat or screenshots.</p>
      <label for="klingKeyInput">Kling API Key</label>
      <input id="klingKeyInput" type="password" autocomplete="off" spellcheck="false" required>
      <p class="klingKeyStatus" role="status"></p>
      <div class="klingKeyActions">
        <button type="button" data-cancel>Cancel</button>
        <button type="submit">Connect</button>
      </div>
    </form>`;
  document.body.appendChild(dialog);
  const form = dialog.querySelector("form");
  const input = dialog.querySelector("input");
  const status = dialog.querySelector('[role="status"]');
  const submit = dialog.querySelector('[type="submit"]');
  let dialogVersion = 0;
  const logout = () => {
    key = "";
    session++;
    onChange();
  };
  window.addEventListener("pagehide", () => {
    if(dialog.open) dialog.close();
    input.value = "";
    if(key) logout();
  });
  dialog.querySelector("[data-cancel]").addEventListener("click", () => dialog.close());
  dialog.addEventListener("close", () => { dialogVersion++; input.value = ""; status.textContent = ""; });
  form.addEventListener("submit", async event => {
    event.preventDefault();
    if(!/^[\x21-\x7e]+$/.test(input.value)){
      status.textContent = "Enter the API Key without quotes or whitespace.";
      return;
    }
    submit.disabled = true;
    status.textContent = "Checking local service...";
    const version = dialogVersion;
    try {
      const response = await fetch("/api/kling/status", { headers: { "X-Oniwire-Request": "1" }, cache: "no-store" });
      if(!response.ok) throw new Error(`Local Kling service returned HTTP ${response.status}.`);
      const data = await response.json();
      if(data.service !== "oniwire-kling") throw new Error("This is not the Oniwire Kling service.");
      if(!dialog.open || version !== dialogVersion) return;
      key = input.value;
      session++;
      dialog.close();
      onChange();
    }catch(error){
      if(dialog.open && version === dialogVersion) status.textContent = `Cannot connect to the local Kling service. Start or restart it as described in the README. ${error.message}`;
    }finally{
      submit.disabled = false;
    }
  });
  return {
    connected: () => Boolean(key),
    open(){
      if(dialog.open) return;
      status.textContent = "";
      dialog.showModal();
      input.focus();
    },
    logout,
    begin(){
      if(!key) throw new Error("Connect a Kling API key first.");
      return session;
    },
    headers(expectedSession){
      if(!key || expectedSession !== session){
        const error = new Error("Kling key disconnected. Reconnect to use Kling.");
        error.rejected = true;
        throw error;
      }
      return { "X-Oniwire-Request": "1", "X-Oniwire-Kling-Key": key };
    }
  };
};
