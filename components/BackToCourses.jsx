import Link from "next/link";
import { routes } from "@/lib/routes";
import Arrow from "@/components/Arrow";

export default function BackToCourses() {
  return <Link href={routes.courses} className="tp-btn tp-btn-ghost back-link"><Arrow direction="left" /> Back to courses</Link>;
}
