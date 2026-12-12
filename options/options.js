import { clearActiveApiKey, getApiKey, saveApiKey } from "../shared/storage.js";

const els = {
  apiKeyInput: document.getElementById("api-key-input"),
  btnSave: document.getElementById("btn-save-key"),
  btnClear: document.getElementById("btn-clear-key"),
  statusMsg: document.getElementById("status-msg")
};

function setMessage(text) {
  els.statusMsg.textContent = text;
}

async function init() {
  const activeKey = await getApiKey();
  els.apiKeyInput.value = activeKey;

  els.btnSave.addEventListener("click", async () => {
    const val = els.apiKeyInput.value.trim();
    if (!val) {
      setMessage("Enter an API key first.");
      return;
    }
    await saveApiKey(val);
    setMessage("Saved API key locally.");
  });

  els.btnClear.addEventListener("click", async () => {
    await clearActiveApiKey();
    els.apiKeyInput.value = "";
    setMessage("Cleared API key.");
  });
}

init();
