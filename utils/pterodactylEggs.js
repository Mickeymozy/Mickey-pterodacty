function normalizeEggEntries(entries, included = [], nestFallback = {}) {
  const includedById = new Map(included.map((item) => [`${item.type}:${item.id}`, item]));
  return entries.map((entry) => {
    const attrs = entry?.attributes || {};
    const id = Number(attrs.id ?? entry?.id);
    const relationships = entry?.relationships || attrs.relationships || {};
    const variableRefs = relationships.variables?.data || [];
    const environment = { ...(attrs.environment || {}) };

    for (const variableRef of variableRefs) {
      const variable = variableRef?.attributes || includedById.get(`${variableRef?.type}:${variableRef?.id}`)?.attributes || variableRef;
      if (variable?.env_variable && variable.default_value !== undefined && variable.default_value !== null) {
        environment[variable.env_variable] = String(variable.default_value);
      }
    }

    const nest = relationships.nest?.data?.attributes || relationships.nest?.data || null;
    return {
      id,
      name: attrs.name || `Egg ${id}`,
      nestId: Number(attrs.nest_id ?? attrs.nestId ?? nest?.id ?? nestFallback.id) || null,
      nestName: attrs.nest_name || nest?.name || nestFallback.name || '',
      docker_image: attrs.docker_image || attrs.dockerImage || '',
      startup: attrs.startup || '',
      startup_command: attrs.startup || attrs.startup_command || environment.STARTUP_CMD || '',
      environment
    };
  }).filter((egg) => Number.isFinite(egg.id) && egg.id > 0);
}

async function fetchFromApplicationApi(applicationApi) {
  if (!applicationApi) return [];

  const eggs = [];
  for (let page = 1; page <= 100; page += 1) {
    const nestsResponse = await applicationApi.get('/nests', { params: { per_page: 100, page } });
    const nests = nestsResponse.data?.data;
    if (!Array.isArray(nests)) break;

    for (const nestEntry of nests) {
      const nestAttrs = nestEntry?.attributes || {};
      const nestId = Number(nestAttrs.id ?? nestEntry?.id);
      if (!Number.isFinite(nestId) || nestId < 1) continue;

      for (let eggPage = 1; eggPage <= 100; eggPage += 1) {
        const eggsResponse = await applicationApi.get(`/nests/${nestId}/eggs`, {
          params: { per_page: 100, page: eggPage, include: 'variables' }
        });
        const eggEntries = eggsResponse.data?.data;
        if (!Array.isArray(eggEntries)) break;

        eggs.push(...normalizeEggEntries(eggEntries, eggsResponse.data?.included || [], {
          id: nestId,
          name: nestAttrs.name || ''
        }));

        const totalPages = Number(eggsResponse.data?.meta?.pagination?.total_pages);
        if (Number.isFinite(totalPages) && totalPages > 0) {
          if (eggPage >= totalPages) break;
        } else if (eggEntries.length < 100) {
          break;
        }
      }
    }

    const totalPages = Number(nestsResponse.data?.meta?.pagination?.total_pages);
    if (Number.isFinite(totalPages) && totalPages > 0) {
      if (page >= totalPages) break;
    } else if (nests.length < 100) {
      break;
    }
  }

  return eggs;
}

async function fetchPterodactylEggs(adminApi, applicationApi) {
  if (adminApi) {
    try {
      const entries = [];
      const included = [];
      for (let page = 1; page <= 100; page += 1) {
        const response = await adminApi.get('/eggs', {
          params: { per_page: 100, page, include: 'variables' }
        });
        const pageEntries = response.data?.data;
        if (!Array.isArray(pageEntries)) break;

        entries.push(...pageEntries);
        if (Array.isArray(response.data?.included)) included.push(...response.data.included);

        const totalPages = Number(response.data?.meta?.pagination?.total_pages);
        if (Number.isFinite(totalPages) && totalPages > 0) {
          if (page >= totalPages) break;
        } else if (pageEntries.length < 100) {
          break;
        }
      }

      if (entries.length) return normalizeEggEntries(entries, included);
    } catch (error) {
      const status = error?.response?.status;
      if (status !== 404 && status !== 405) throw error;
    }
  }

  if (!applicationApi) {
    throw new Error('Pterodactyl Egg API is not configured. Weka PANEL_ADMIN_API_KEY au PANEL_API_KEY.')
  }

  const eggs = await fetchFromApplicationApi(applicationApi);
  if (eggs.length) return eggs;
  throw new Error('Hakuna eggs zilizopatikana kupitia Pterodactyl. Hakikisha nests na eggs zipo kwenye panel na API key ina ruhusa.');
}

module.exports = { fetchPterodactylEggs };
