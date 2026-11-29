(function(root){
  const MAX_PROJECT_BYTES = 50000000;
  const RESUMABLE_THRESHOLD = 6000000;
  const BUCKET = "oniwire-projects-private";
  const TABLE = "oniwire_cloud_projects";
  const FOLDERS = "oniwire_cloud_folders";
  const PROJECT_FIELDS = "id,name,revision,object_path,size_bytes,updated_at,folder_id";

  function createCloudService({ client, Upload, url, publishableKey, randomUUID = () => crypto.randomUUID() }){
    async function user(){
      const { data, error } = await client.auth.getUser();
      if(error) throw new Error(`Could not verify your account: ${error.message}`);
      if(!data?.user?.id) throw new Error("Please sign in again.");
      return data.user;
    }

    async function sameUser(id){
      const current = await user();
      if(current.id !== id) throw new Error("The signed-in account changed. Please try again.");
    }

    function encode(graph){
      if(!graph || !Array.isArray(graph.nodes) || !Array.isArray(graph.wires)){
        throw new Error("Invalid project data; nothing was uploaded.");
      }
      const blob = new Blob([JSON.stringify(graph)], { type: "application/json" });
      if(blob.size > MAX_PROJECT_BYTES){
        throw new Error("Project exceeds the 50 MB online limit. Your local project was not changed.");
      }
      return blob;
    }

    function pathFor(userId, projectId, revision){
      return `${userId}/${projectId}/${revision}.json`;
    }

    async function upload(path, blob, progress){
      if(blob.size <= RESUMABLE_THRESHOLD){
        const { error } = await client.storage.from(BUCKET).upload(path, blob, { contentType: "application/json", upsert: false });
        if(error) throw new Error(`Upload failed: ${error.message}`);
        return;
      }
      const { data, error } = await client.auth.getSession();
      if(error || !data?.session?.access_token) throw new Error("Session expired. Please sign in again.");
      const endpoint = url.replace(/\.supabase\.co\/?$/, ".storage.supabase.co") + "/storage/v1/upload/resumable";
      await new Promise((resolve, reject) => {
        const transfer = new Upload(blob, {
          endpoint,
          headers: { authorization: `Bearer ${data.session.access_token}`, apikey: publishableKey },
          metadata: { bucketName: BUCKET, objectName: path, contentType: "application/json", cacheControl: "3600" },
          chunkSize: 6 * 1024 * 1024,
          retryDelays: [0, 3000, 5000, 10000],
          storeFingerprintForResuming: false,
          removeFingerprintOnSuccess: true,
          onProgress: (sent, total) => { if(progress) progress(sent, total); },
          onError: (uploadError) => reject(new Error(`Upload failed: ${uploadError.message}`)),
          onSuccess: resolve
        });
        transfer.start();
      });
    }

    async function cleanup(path){
      const { error } = await client.storage.from(BUCKET).remove([path]);
      return error ? `Could not remove an old or temporary file: ${error.message}` : "";
    }

    async function list(){
      await user();
      const { data, error } = await client.from(TABLE).select(PROJECT_FIELDS).order("updated_at", { ascending: false });
      if(error) throw new Error(`Could not load online projects: ${error.message}`);
      return data;
    }

    async function create(name, graph, progress, folderId = null){
      const cleanName = String(name || "").trim();
      if(!cleanName || cleanName.length > 120) throw new Error("Enter a project name of 1–120 characters.");
      const blob = encode(graph);
      const current = await user();
      const id = randomUUID();
      const revision = randomUUID();
      const objectPath = pathFor(current.id, id, revision);
      await upload(objectPath, blob, progress);
      await sameUser(current.id);
      const { data, error } = await client.from(TABLE).insert({
        id, owner_id: current.id, name: cleanName, revision, size_bytes: blob.size, folder_id: folderId
      }).select(PROJECT_FIELDS).single();
      if(error){
        if(error.code === "23505"){
          const warning = await cleanup(objectPath);
          throw new Error(`An online project with this name already exists.${warning ? ` ${warning}` : ""}`);
        }
        throw new Error(`Could not confirm the online save: ${error.message}. Check the online list before retrying.`);
      }
      return { project: data, warning: "" };
    }

    async function update(project, graph, progress){
      if(!project?.id || !project?.revision || !project?.object_path) throw new Error("Select an online project first.");
      const blob = encode(graph);
      const current = await user();
      const revision = randomUUID();
      const objectPath = pathFor(current.id, project.id, revision);
      await upload(objectPath, blob, progress);
      await sameUser(current.id);
      const { data, error } = await client.from(TABLE)
        .update({ revision, size_bytes: blob.size, updated_at: new Date().toISOString() })
        .eq("id", project.id).eq("revision", project.revision)
        .select(PROJECT_FIELDS);
      if(error) throw new Error(`Could not confirm the online save: ${error.message}. Check the online list before retrying.`);
      if(!data?.length){
        const warning = await cleanup(objectPath);
        throw new Error(`This project changed elsewhere. Your current work was not overwritten. Reload the online list before trying again.${warning ? ` ${warning}` : ""}`);
      }
      const warning = await cleanup(project.object_path);
      return { project: data[0], warning: warning ? `Saved. ${warning}` : "" };
    }

    async function load(project){
      if(!project?.object_path) throw new Error("Select an online project first.");
      const current = await user();
      const { data, error } = await client.storage.from(BUCKET).download(project.object_path);
      if(error) throw new Error(`Could not download project: ${error.message}. Refresh the online list and try again.`);
      await sameUser(current.id);
      let graph;
      try { graph = JSON.parse(await data.text()); }
      catch { throw new Error("The online project is not valid JSON; your current work was not changed."); }
      if(!graph || !Array.isArray(graph.nodes) || !Array.isArray(graph.wires)){
        throw new Error("The online project is invalid; your current work was not changed.");
      }
      await sameUser(current.id);
      return graph;
    }

    async function remove(project, expectedFolder){
      if(!project?.id || !project?.revision || !project?.object_path) throw new Error("Select an online project first.");
      await user();
      let query = client.from(TABLE).delete().eq("id", project.id).eq("revision", project.revision);
      if(expectedFolder !== undefined) query = expectedFolder === null
        ? query.is("folder_id", null) : query.eq("folder_id", expectedFolder);
      const { data, error } = await query.select("id");
      if(error) throw new Error(`Could not confirm deletion: ${error.message}. Refresh the online list before retrying.`);
      if(!data?.length) throw new Error("This project changed elsewhere. Refresh the online list before deleting.");
      const warning = await cleanup(project.object_path);
      return warning ? `Project deleted. ${warning}` : "";
    }

    async function listFolders(){
      await user();
      const { data, error } = await client.from(FOLDERS).select("id,name").order("name");
      if(error) throw new Error(`Could not load folders: ${error.message}`);
      return data;
    }

    function folderName(name){
      const clean = String(name || "").trim();
      if(!clean || clean.length > 120) throw new Error("Enter a folder name of 1–120 characters.");
      return clean;
    }

    async function createFolder(name){
      const current = await user();
      const { data, error } = await client.from(FOLDERS)
        .insert({ id: randomUUID(), owner_id: current.id, name: folderName(name) })
        .select("id,name").single();
      if(error) throw new Error(`Could not create folder: ${error.message}`);
      return data;
    }

    async function renameFolder(folder, name){
      await user();
      const { data, error } = await client.from(FOLDERS).update({ name: folderName(name) })
        .eq("id", folder.id).eq("name", folder.name).select("id,name");
      if(error) throw new Error(`Could not rename folder: ${error.message}`);
      if(!data?.length) throw new Error("This folder changed elsewhere. Refresh and try again.");
      return data[0];
    }

    async function moveProject(project, folderId){
      await user();
      let query = client.from(TABLE).update({ folder_id: folderId })
        .eq("id", project.id).eq("revision", project.revision);
      query = project.folder_id == null ? query.is("folder_id", null) : query.eq("folder_id", project.folder_id);
      const { data, error } = await query.select(PROJECT_FIELDS);
      if(error) throw new Error(`Could not move project "${project.name}": ${error.message}`);
      if(!data?.length) throw new Error(`Project "${project.name}" changed elsewhere. Refresh and try again.`);
      return data[0];
    }

    async function deleteFolder(folder, folderProjects, destination, deleteProjects){
      const current = await user();
      const warnings = [];
      let completed = 0;
      try {
        for(const project of folderProjects){
          await sameUser(current.id);
          if(deleteProjects){
            const warning = await remove(project, folder.id);
            if(warning) warnings.push(`${project.name}: ${warning}`);
          }else{
            await moveProject(project, destination);
          }
          completed++;
        }
        await sameUser(current.id);
        const { data, error } = await client.from(FOLDERS).delete()
          .eq("id", folder.id).eq("name", folder.name).select("id");
        if(error) throw new Error(`Could not delete folder: ${error.message}`);
        if(!data?.length) throw new Error("This folder changed elsewhere. Refresh and try again.");
      }catch(error){
        throw new Error(`${completed} of ${folderProjects.length} projects ${deleteProjects ? "deleted" : "moved"}; folder was not confirmed deleted. ${error.message}${warnings.length ? ` ${warnings.join(" ")}` : ""} Refresh before retrying.`);
      }
      return warnings.join(" ");
    }

    return { list, create, update, load, remove, listFolders, createFolder, renameFolder, moveProject, deleteFolder };
  }

  const api = { createCloudService, MAX_PROJECT_BYTES, RESUMABLE_THRESHOLD };
  if(typeof module !== "undefined" && module.exports) module.exports = api;
  else root.OniwireCloudService = api;
})(typeof window !== "undefined" ? window : globalThis);
