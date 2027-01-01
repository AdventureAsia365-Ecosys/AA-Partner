// web/tests/inboxNav.ts — AA-1333: next/navigation for the Inbox tests: the URL's query, and what the page pushed.
export const nav = { search: "", refresh: 0, pushed: [] as string[], render: () => {} };

export const navigation = {
  useRouter: () => ({ refresh: () => (nav.refresh += 1), push: (href: string) => nav.pushed.push(href), replace: () => {} }),
  useSearchParams: () => new URLSearchParams(nav.search),
  usePathname: () => "/inbox",
};
