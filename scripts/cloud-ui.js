window.initOniwireCloud = function initOniwireCloud({ utilsApi, serializeGraph, loadGraph, pushHistory, validateGraph, toast, setActiveProjectName }){
  const config = window.ONIWIRE_CLOUD_CONFIG;
  const panel = document.getElementById("cloudPanel");
  if(!panel || !config || (!config.url && !config.publishableKey)) return;
  const byId = (id) => document.getElementById(id);
  const openButton = byId("cloudOpen");
  openButton.hidden = false;
  byId("cloudShortcuts").hidden = false;
  const status = byId("cloudStatus");
  const signedOut = byId("cloudSignedOut");
  const signedIn = byId("cloudSignedIn");
  const email = byId("cloudEmail");
  const code = byId("cloudCode");
  const projectName = byId("cloudProjectName");
  const projectList = byId("cloudProjectList");
  const folderList = byId("cloudFolderList");
  const deleteOptions = byId("cloudFolderDeleteOptions");
  const moveOptions = byId("cloudMoveOptions");
  const moveDestination = byId("cloudMoveDestination");
  let client;
  let service;
  let session = null;
  let projects = [];
  let folders = [];
  let folderId = "";
  let busy = false;
  let listRequest = 0;
  let workspaceMode = "load";
  let saveTarget = null;
  let canvasGeneration = 0;

  function show(message){ status.textContent = message; }
  function setBusy(value){
    busy = value;
    panel.querySelectorAll("button").forEach(button => { button.disabled = value; });
    byId("cloudQuickSave").disabled = value;
    byId("cloudQuickSaveAs").disabled = value;
  }
  function resetSaveTarget(){
    saveTarget = null;
    canvasGeneration++;
    projectName.value = "";
    renderSaveTarget();
  }
  function renderSaveTarget(){
    byId("cloudQuickSave").title = saveTarget
      ? `Save changes to "${saveTarget.project.name}" (Ctrl/Cmd + S)`
      : "Save a new cloud project (Ctrl/Cmd + S)";
  }
  function rememberSaveTarget(project, owner, generation){
    if(session?.user?.id !== owner || canvasGeneration !== generation) return false;
    saveTarget = { owner, project: { ...project } };
    setActiveProjectName?.(project.name);
    renderSaveTarget();
    return true;
  }
  async function finishSave(result, owner, generation, notify = false){
    const remembered = rememberSaveTarget(result.project, owner, generation);
    let message = result.warning || `Saved "${result.project.name}" online.`;
    if(!remembered) message += " The canvas or account changed; next Save will open Save as.";
    show(message);
    if(notify) toast(message);
    try { await refresh(result.project.id); }
    catch(error){ throw new Error(`${message} Could not refresh projects: ${error.message}`); }
  }
  function renderSession(){
    signedOut.hidden = Boolean(session);
    signedIn.hidden = !session;
    panel.classList.toggle("isSignedOut", !session);
    openButton.classList.toggle("signedIn", Boolean(session));
    openButton.title = session ? "Cloud workspace (signed in)" : "Account and cloud projects";
    byId("cloudAccountBar").hidden = !session;
    byId("cloudAccount").textContent = session ? session.user.email || "Account" : "";
    byId("cloudAccount").title = byId("cloudAccount").textContent;
    renderMode();
    if(!session){
      resetSaveTarget();
      projects = [];
      folders = [];
      folderId = "";
      projectList.replaceChildren();
      folderList.replaceChildren();
      deleteOptions.hidden = true;
      closeMove();
    }
  }
  function renderMode(){
    const saving = workspaceMode === "save";
    byId("cloudTitle").textContent = session ? (saving ? "Save project" : "Load project") : "Sign in";
    byId("cloudSubtitle").textContent = session
      ? (saving ? "Save a snapshot of your current canvas" : "Choose a folder and load a project")
      : "Access your projects across devices";
    byId("cloudSave").hidden = !saving;
    byId("cloudLoadActions").hidden = saving;
  }
  function closeMove(){
    moveOptions.hidden = true;
    byId("cloudMoveToggle").setAttribute("aria-expanded", "false");
  }
  function selectedProject(){
    const project = projects.find(item => item.id === projectList.value);
    if(!project) throw new Error("Select an online project first.");
    return project;
  }
  function option(value, label){
    const item = document.createElement("option");
    item.value = value;
    item.textContent = label;
    return item;
  }
  function renderLists(selectedId){
    if(folderId && !folders.some(folder => folder.id === folderId)) folderId = "";
    folderList.replaceChildren(option("", "Root"),
      ...folders.map(folder => option(folder.id, folder.name)));
    folderList.value = folderId;
    const folder = folders.find(item => item.id === folderId);
    byId("cloudFolderTitle").textContent = folder ? folder.name : "Root projects";
    byId("cloudFolderRename").disabled = busy || !folder;
    byId("cloudFolderDelete").disabled = busy || !folder;
    projectList.replaceChildren();
    const visible = projects.filter(project => (project.folder_id || "") === folderId);
    if(!visible.length){
      const empty = option("", "No projects in this folder");
      empty.disabled = true;
      projectList.appendChild(empty);
    }else{
      for(const project of visible) projectList.appendChild(option(project.id, project.name));
      projectList.value = visible.some(project => project.id === selectedId) ? selectedId : visible[0].id;
    }
    const previousDestination = moveDestination.value;
    const destinations = [
      ...(!folderId ? [] : [option("", "Root")]),
      ...folders.filter(item => item.id !== folderId).map(item => option(item.id, item.name))
    ];
    moveDestination.replaceChildren(...destinations);
    if(destinations.some(item => item.value === previousDestination)) moveDestination.value = previousDestination;
    if(!destinations.length){
      const empty = option("", "Create another folder first");
      empty.disabled = true;
      moveDestination.appendChild(empty);
    }
    const hasSelection = visible.some(project => project.id === projectList.value);
    for(const id of ["cloudLoad", "cloudUpdate", "cloudDelete"]){
      byId(id).disabled = busy || !hasSelection;
    }
    byId("cloudMoveToggle").disabled = busy || !hasSelection || !destinations.length;
    byId("cloudMove").disabled = busy || !hasSelection || !destinations.length;
    byId("cloudDeleteDestination").replaceChildren(option("", "Root"),
      ...folders.filter(item => item.id !== folderId).map(item => option(item.id, item.name)));
  }
  async function refresh(selectedId){
    if(!session) throw new Error("Please sign in first.");
    const owner = session.user.id;
    const request = ++listRequest;
    const [result, folderResult] = await Promise.all([service.list(), service.listFolders()]);
    if(request !== listRequest || session?.user?.id !== owner) return;
    projects = result;
    folders = folderResult;
    if(saveTarget && !projects.some(project => project.id === saveTarget.project.id)) resetSaveTarget();
    renderLists(selectedId);
  }
  function progress(sent, total){
    show(`Uploading ${Math.round(sent / total * 100)}%...`);
  }
  function run(action, notify = false){
    return async () => {
      if(busy){
        if(notify) toast("Please wait for the current operation to finish.");
        return;
      }
      setBusy(true);
      try { await action(); }
      catch(error){
        console.error("Online project operation failed:", error.message);
        show(error.message);
        if(notify) toast(error.message);
      }finally{
        setBusy(false);
        if(session) renderLists(projectList.value);
      }
    };
  }
  function safeGraph(graph){
    if(!validateGraph(graph)) throw new Error("This project is invalid or uses unsupported nodes. Your current work was not changed.");
    return graph;
  }

  function openWorkspace(mode){
    workspaceMode = mode;
    renderMode();
    closeMove();
    deleteOptions.hidden = true;
    if(!panel.open) panel.showModal();
    byId(session ? (mode === "save" ? "cloudProjectName" : "cloudProjectList") : "cloudEmail").focus();
  }
  openButton.addEventListener("click", () => openWorkspace("load"));
  const saveCurrent = run(async () => {
    if(!session || !saveTarget){
      openWorkspace("save");
      return;
    }
    const owner = session.user.id;
    const generation = canvasGeneration;
    toast(`Saving "${saveTarget.project.name}"...`);
    const result = await service.update(saveTarget.project, safeGraph(serializeGraph()), progress);
    await finishSave(result, owner, generation, true);
  }, true);
  byId("cloudQuickSave").addEventListener("click", saveCurrent);
  byId("cloudQuickSaveAs").addEventListener("click", () => {
    projectName.value = "";
    openWorkspace("save");
  });
  byId("cloudClose").addEventListener("click", () => { closeMove(); panel.close(); });
  folderList.addEventListener("change", () => {
    folderId = folderList.value;
    deleteOptions.hidden = true;
    closeMove();
    renderLists();
  });
  projectList.addEventListener("change", () => { closeMove(); renderLists(projectList.value); });
  byId("cloudMoveToggle").addEventListener("click", run(async () => {
    const project = selectedProject();
    byId("cloudMoveTitle").textContent = `Move "${project.name}"`;
    moveOptions.hidden = false;
    byId("cloudMoveToggle").setAttribute("aria-expanded", "true");
    moveDestination.focus();
  }));
  byId("cloudMoveCancel").addEventListener("click", () => {
    closeMove();
    byId("cloudMoveToggle").focus();
  });
  byId("cloudFolderCreate").addEventListener("click", run(async () => {
    const name = window.prompt("New folder name:");
    if(name === null) return;
    const folder = await service.createFolder(name);
    folderId = folder.id;
    await refresh();
    show("Folder created.");
  }));
  byId("cloudFolderRename").addEventListener("click", run(async () => {
    const folder = folders.find(item => item.id === folderId);
    if(!folder) throw new Error("Select a folder first.");
    const name = window.prompt("Rename folder:", folder.name);
    if(name === null) return;
    await service.renameFolder(folder, name);
    await refresh(projectList.value);
    show("Folder renamed.");
  }));
  byId("cloudFolderDelete").addEventListener("click", () => {
    if(!folderId) return;
    deleteOptions.hidden = false;
  });
  byId("cloudFolderDeleteCancel").addEventListener("click", () => { deleteOptions.hidden = true; });
  async function removeFolder(deleteProjects){
    const folder = folders.find(item => item.id === folderId);
    if(!folder) throw new Error("Select a folder first.");
    const contained = projects.filter(project => project.folder_id === folder.id);
    const destination = byId("cloudDeleteDestination").value || null;
    const destinationName = folders.find(item => item.id === destination)?.name || "Root";
    const action = deleteProjects ? `permanently delete ${contained.length} project(s)` : `move ${contained.length} project(s) to "${destinationName}"`;
    if(!window.confirm(`Delete folder "${folder.name}" and ${action}?`)) return;
    show("Updating folder...");
    try {
      const warning = await service.deleteFolder(folder, contained, destination, deleteProjects);
      folderId = "";
      deleteOptions.hidden = true;
      await refresh();
      show(warning || "Folder deleted.");
    }catch(error){
      try { await refresh(); }
      catch(refreshError){ throw new Error(`${error.message} Could not refresh: ${refreshError.message}`); }
      throw error;
    }
  }
  byId("cloudFolderMoveDelete").addEventListener("click", run(() => removeFolder(false)));
  byId("cloudFolderDeleteAll").addEventListener("click", run(() => removeFolder(true)));
  byId("cloudMove").addEventListener("click", run(async () => {
    const project = selectedProject();
    const destination = moveDestination.value || null;
    if((project.folder_id || null) === destination) throw new Error("Project is already in that folder.");
    await service.moveProject(project, destination);
    closeMove();
    await refresh();
    show("Project moved.");
  }));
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
    show("");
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
    const owner = session.user.id;
    const generation = canvasGeneration;
    show("Saving a snapshot online...");
    const result = await service.create(projectName.value, safeGraph(serializeGraph()), progress, folderId || null);
    await finishSave(result, owner, generation);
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
    const result = await service.create(selected, safeGraph(graph), progress, folderId || null);
    await refresh(result.project.id);
    show(result.warning || "Copied online. The local project was not changed.");
  }));
  const loadSelectedProject = run(async () => {
    const project = selectedProject();
    if(!window.confirm(`Load "${project.name}"? This replaces the current canvas. Save your current work first.`)) return;
    const owner = session.user.id;
    const generation = canvasGeneration;
    const previousSaveTarget = saveTarget;
    const previous = JSON.stringify(serializeGraph());
    show("Downloading online project...");
    const graph = safeGraph(await service.load(project));
    if(session?.user?.id !== owner){
      throw new Error("The signed-in account changed during download. Nothing was loaded.");
    }
    if(canvasGeneration !== generation || JSON.stringify(serializeGraph()) !== previous){
      throw new Error("The current canvas changed during download. Nothing was loaded; save your work and try again.");
    }
    pushHistory();
    try { loadGraph(graph); }
    catch(error){
      loadGraph(JSON.parse(previous));
      saveTarget = previousSaveTarget;
      renderSaveTarget();
      throw new Error(`Could not load the project; the previous canvas was restored: ${error.message}`);
    }
    rememberSaveTarget(project, owner, canvasGeneration);
    projectName.value = project.name;
    show("Loaded online project. Local saved projects were not changed.");
    closeMove();
    panel.close();
  });
  byId("cloudLoad").addEventListener("click", loadSelectedProject);
  projectList.addEventListener("dblclick", loadSelectedProject);
  byId("cloudUpdate").addEventListener("click", run(async () => {
    const project = selectedProject();
    if(!window.confirm(`Replace online project "${project.name}" with a snapshot of the current canvas?`)) return;
    const owner = session.user.id;
    const generation = canvasGeneration;
    show("Updating online project...");
    const result = await service.update(project, safeGraph(serializeGraph()), progress);
    await finishSave(result, owner, generation);
  }));
  byId("cloudDelete").addEventListener("click", run(async () => {
    const project = selectedProject();
    if(!window.confirm(`Delete online project "${project.name}"? Local projects will not be deleted.`)) return;
    show("Deleting online project...");
    const warning = await service.remove(project);
    if(saveTarget?.project.id === project.id) resetSaveTarget();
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
        resetSaveTarget();
        listRequest++;
        projects = [];
        folders = [];
        folderId = "";
        projectList.replaceChildren();
        folderList.replaceChildren();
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
    show(session ? "" : "Enter your email to sign in or create an account.");
  }
  setBusy(true);
  start().then(() => {
    if(client){
      setBusy(false);
      if(session) renderLists(projectList.value);
    }
  }).catch(error => {
    console.error("Cloud initialization failed:", error.message);
    setBusy(false);
    if(session) renderLists(projectList.value);
    show(`Online features unavailable: ${error.message}`);
  });
  return { resetSaveTarget, save: saveCurrent };
};
