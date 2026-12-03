import { requireViewer } from "@/lib/auth";
import { fetchAll, requireUuid } from "@/lib/db";
import { fetchCourseMaterials } from "@/lib/queries";
import { generationCountFromParam } from "@/lib/question-suggestions";
import { isAdmin } from "@/lib/roles";
import AdminPage from "../../../AdminPage";
import QuestionBankClient from "../../../questions/QuestionBankClient";
import CourseHeader from "../CourseHeader";
import { loadCourseHeader } from "../course-data";

export default async function CourseQuestionsPage({ params, searchParams }) {
  const id = requireUuid((await params).id);
  const { suggest, reading, main } = await searchParams;
  const { supabase, profile } = await requireViewer(isAdmin);

  const [header, questions, materials] = await Promise.all([
    loadCourseHeader(supabase, id),
    fetchAll(() => supabase.from("questions").select("*").eq("course_id", id).order("created_at").order("id"), "questions"),
    fetchCourseMaterials(supabase, id, "id, position, title, kind"),
  ]);
  const archived = Boolean(header.course.archived_at);

  return (
    <AdminPage profile={profile}>
      <main className="tp-page tp-fade-in">
        <CourseHeader {...header} active="questions" />
        <QuestionBankClient
          course={header.course}
          readOnly={archived}
          materials={materials}
          initialQuestions={questions}
          autoSuggest={suggest === "1" && !archived}
          initialGenerationCounts={{ reading: generationCountFromParam(reading, "reading"), main: generationCountFromParam(main, "main") }}
        />
      </main>
    </AdminPage>
  );
}
