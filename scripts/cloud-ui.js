window.initOniwireCloud = function initOniwireCloud({ utilsApi, serializeGraph, loadGraph, pushHistory, validateGraph }){
  const config = window.ONIWIRE_CLOUD_CONFIG;
  const panel = document.getElementById("cloudPanel");
  if(!panel || !config || (!config.url && !config.publishableKey)) return;
  panel.hidden = false;
  const byId = (id) => document.getElementById(id);
  const status = byId("cloudStatus");
  const signedOut = byId("cloudSignedOut");
  const signedIn = byId("cloudSignedIn");
  const email = byId("cloudEmail");
  const code = byId("cloudCode");
  const projectName = byId("cloudProjectName");
  const projectList = byId("cloudProjectList");
  let client;
  let service;
  let session = null;
  let projects = [];
  let busy = false;
  let listRequest = 0;

  function show(message){ status.textContent = message; }
  function setBusy(value){
    busy = value;
    panel.querySelectorAll("button").forEach(button => { button.disabled = value; });
  }
  function renderSession(){
    signedOut.hidden = Boolean(session);
    signedIn.hidden = !session;
    byId("cloudAccount").textContent = session ? `Signed in: ${session.user.email || "account"}` : "";
    if(!session){
      projects = [];
      projectList.replaceChildren();
    }
  }
  function selectedProject(){
    const project = projects.find(item => item.id === projectList.value);
    if(!project) throw new Error("Select an online project first.");
    return project;
  }
  async function refresh(selectedId){
    if(!session) throw new Error("Please sign in first.");
    const owner = session.user.id;
    const request = ++listRequest;
    const result = await service.list();
    if(request !== listRequest || session?.user?.id !== owner) return;
    projects = result;
    projectList.replaceChildren();
    if(!projects.length){
      const option = document.createElement("option");
      option.textContent = "No online projects";
      option.value = "";
      option.disabled = true;
      projectList.appendChild(option);
      return;
    }
    for(const project of projects){
      const option = document.createElement("option");
      option.value = project.id;
      option.textContent = project.name;
      projectList.appendChild(option);
    }
    if(selectedId && projects.some(project => project.id === selectedId)) projectList.value = selectedId;
  }
  function progress(sent, total){
    show(`Uploading ${Math.round(sent / total * 100)}%...`);
  }
  function run(action){
    return async () => {
      if(busy) return;
      setBusy(true);
      try { await action(); }
      catch(error){
        console.error("Online project operation failed:", error.message);
        show(error.message);
      }finally{ setBusy(false); }
    };
  }
  function safeGraph(graph){
    if(!validateGraph(graph)) throw new Error("This project is invalid or uses unsupported nodes. Your current work was not changed.");
    return graph;
  }

  byId("cloudSendCode").addEventListener("click", run(async () => {
    const address = email.value.trim();
    if(!address || !email.checkValidity()) throw new Error("Enter a valid email address.");
    show("Sending login code...");
    const { error } = await client.auth.signInWithOtp({ email: address, options: { shouldCreateUser: true } });
    if(error) throw new Error(`Could not send code: ${error.message}`);
    show("Check your email for a code to sign in or create your account.");
  }));
  byId("cloudVerifyCode").addEventListener("click", run(async () => {
    const address = email.value.trim();
    const token = code.value.trim();
    if(!address || !token) throw new Error("Enter your email and the code.");
    show("Signing in...");
    const { error } = await client.auth.verifyOtp({ email: address, token, type: "email" });
    if(error) throw new Error(`Sign-in failed: ${error.message}`);
    code.value = "";
    show("Signed in.");
  }));
  byId("cloudSignOut").addEventListener("click", run(async () => {
    const { error } = await client.auth.signOut();
    if(error) throw new Error(`Could not sign out: ${error.message}`);
    session = null;
    listRequest++;
    renderSession();
    show("Signed out. Local projects are unchanged.");
  }));
  byId("cloudRefresh").addEventListener("click", run(async () => {
    show("Loading online projects...");
    await refresh(projectList.value);
    show("Online list refreshed.");
  }));
  byId("cloudCreate").addEventListener("click", run(async () => {
    show("Saving a snapshot online...");
    const result = await service.create(projectName.value, safeGraph(serializeGraph()), progress);
    await refresh(result.project.id);
    show(result.warning || "Saved online. Local projects were not changed.");
  }));
  byId("cloudCopyLocal").addEventListener("click", run(async () => {
    const selected = byId("projectList").value;
    if(!selected) throw new Error("Select a local project first.");
    show("Reading local project...");
    const raw = await utilsApi.getProjectBlob(selected);
    if(!raw) throw new Error("The selected local project was not found.");
    let graph;
    try { graph = JSON.parse(raw); }
    catch { throw new Error("The selected local project is invalid; nothing was uploaded."); }
    show("Copying the selected local project online...");
    const result = await service.create(selected, safeGraph(graph), progress);
    await refresh(result.project.id);
    show(result.warning || "Copied online. The local project was not changed.");
  }));
  byId("cloudLoad").addEventListener("click", run(async () => {
    const project = selectedProject();
    if(!window.confirm(`Load "${project.name}"? This replaces the current canvas. Save your current work first.`)) return;
    const owner = session.user.id;
    const previous = JSON.stringify(serializeGraph());
    show("Downloading online project...");
    const graph = safeGraph(await service.load(project));
    if(session?.user?.id !== owner){
      throw new Error("The signed-in account changed during download. Nothing was loaded.");
    }
    if(JSON.stringify(serializeGraph()) !== previous){
      throw new Error("The current canvas changed during download. Nothing was loaded; save your work and try again.");
    }
    pushHistory();
    try { loadGraph(graph); }
    catch(error){
      loadGraph(JSON.parse(previous));
      throw new Error(`Could not load the project; the previous canvas was restored: ${error.message}`);
    }
    projectName.value = project.name;
    show("Loaded online project. Local saved projects were not changed.");
  }));
  byId("cloudUpdate").addEventListener("click", run(async () => {
    const project = selectedProject();
    if(!window.confirm(`Replace online project "${project.name}" with a snapshot of the current canvas?`)) return;
    show("Updating online project...");
    const result = await service.update(project, safeGraph(serializeGraph()), progress);
    await refresh(result.project.id);
    show(result.warning || "Online project updated. Local projects were not changed.");
  }));
  byId("cloudDelete").addEventListener("click", run(async () => {
    const project = selectedProject();
    if(!window.confirm(`Delete online project "${project.name}"? Local projects will not be deleted.`)) return;
    show("Deleting online project...");
    const warning = await service.remove(project);
    await refresh();
    show(warning || "Online project deleted. Local projects were not changed.");
  }));

  async function start(){
    if(!/^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/.test(config.url) ||
       !/^sb_publishable_[A-Za-z0-9_-]+$/.test(config.publishableKey)){
      show("Cloud configuration is invalid. Use the test project URL and publishable key only; never use a secret key.");
      return;
    }
    const script = document.createElement("script");
    script.src = "vendor/oniwire-cloud-vendor.js";
    await new Promise((resolve, reject) => {
      script.onload = resolve;
      script.onerror = () => reject(new Error("Could not load the local cloud client."));
      document.head.appendChild(script);
    });
    client = window.OniwireCloudVendor.createClient(config.url, config.publishableKey, {
      auth: { detectSessionInUrl: false }
    });
    service = window.OniwireCloudService.createCloudService({
      client, Upload: window.OniwireCloudVendor.Upload, url: config.url, publishableKey: config.publishableKey
    });
    client.auth.onAuthStateChange((_event, nextSession) => {
      if(session?.user?.id !== nextSession?.user?.id){
        listRequest++;
        projects = [];
        projectList.replaceChildren();
        projectName.value = "";
      }
      session = nextSession;
      renderSession();
      if(session){
        setTimeout(() => {
          refresh().catch(error => show(error.message));
        }, 0);
      }else{
        listRequest++;
      }
    });
    const { data, error } = await client.auth.getSession();
    if(error) throw new Error(`Could not restore the session: ${error.message}`);
    session = data.session;
    renderSession();
    if(session) await refresh();
    show(session ? "Signed in." : "Enter your email to sign in or create an account.");
  }
  setBusy(true);
  start().then(() => {
    if(client) setBusy(false);
  }).catch(error => {
    console.error("Cloud initialization failed:", error.message);
    show(`Online features unavailable: ${error.message}`);
  });
};
