/** Playwright --grep matches the full title, including ancestor describe suites. */
export const flattenBrowserSuites = (suites, ancestors = []) => suites.flatMap(s => {
  const titlePath = [...ancestors, s.title];
  return [
    ...(s.specs ?? []).flatMap(p => p.tests.map(t => ({
      id: p.id + ':' + t.projectId,
      name: p.title,
      fullTitle: [t.projectName, ...titlePath, p.title].filter(Boolean).join(' '),
      expected: t.expectedStatus,
      status: t.status,
      results: t.results,
    }))),
    ...flattenBrowserSuites(s.suites ?? [], titlePath),
  ];
});
