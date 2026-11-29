"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { HAS_API } from "@/lib/api";

const links = [
  { href: "/", label: "홈" },
  // 백엔드가 있으면 실시간 중계(시뮬레이션), 없으면 예시 리플레이
  { href: HAS_API ? "/live?mode=live" : "/live", label: "라이브" },
];

function NavLinks() {
  const pathname = usePathname();

  return (
    <nav className="nav" aria-label="주 메뉴">
      {links.map((l) => {
        const active = l.href === "/" ? pathname === "/" : pathname.startsWith(l.href.split("?")[0]);
        return (
          <Link
            key={l.href}
            href={l.href}
            className="nav-link"
            aria-current={active ? "page" : undefined}
          >
            {l.label}
          </Link>
        );
      })}
    </nav>
  );
}

export default NavLinks;
