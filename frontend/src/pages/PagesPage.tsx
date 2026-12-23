import { useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, downloadFile, errorMessage } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Plus,
  FileText,
  Globe,
  ShieldAlert,
  FileArchive,
  Download,
  Upload,
  Copy,
  Archive,
  ArchiveRestore,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { ReportButton } from "@/components/ReportButton";
import { PageHeader } from "@/components/PageHeader";
import { useAuth } from "@/hooks/use-auth";

interface LandingPage {
  id: string;
  name: string;
  slug: string;
  formEnabled: boolean;
  capturesCredentials: boolean;
  screenshotPath: string | null;
  sourceUrl: string | null;
  domainId: string | null;
  isArchived: boolean;
  updatedAt: string;
}

export default function PagesPage() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { hasPermission } = useAuth();
  const canManage = hasPermission("content:manage");
  const [importOpen, setImportOpen] = useState(false);
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [formEnabled, setFormEnabled] = useState(true);
  const [capturesCredentials, setCapturesCredentials] = useState(false);
  const [replacePage, setReplacePage] = useState<LandingPage | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const replaceInputRef = useRef<HTMLInputElement>(null);
  const [searchParams, setSearchParams] = useSearchParams();
  const tab = searchParams.get("tab") === "archived" ? "archived" : "active";
  function setTab(value: string) {
    const next = new URLSearchParams(searchParams);
    if (value === "archived") next.set("tab", "archived");
    else next.delete("tab");
    setSearchParams(next, { replace: true });
  }

  const {
    data,
    isLoading,
    error,
  } = useQuery({
    queryKey: ["pages"],
    queryFn: () =>
      api
        .get<LandingPage[]>("/pages?includeArchived=true")
        .then((r) => r.data),
  });

  const activePages = (data ?? []).filter((p) => !p.isArchived);
  const archivedPages = (data ?? []).filter((p) => p.isArchived);
  const visiblePages = tab === "archived" ? archivedPages : activePages;

  const importMutation = useMutation({
    mutationFn: (file: File) => {
      const form = new FormData();
      form.append("file", file);
      form.append("name", name);
      form.append("slug", slug);
      form.append("formEnabled", String(formEnabled));
      form.append("capturesCredentials", String(capturesCredentials));
      return api
        .post<LandingPage>("/pages/import-archive", form)
        .then((r) => r.data);
    },
    onSuccess: (page) => {
      queryClient.invalidateQueries({ queryKey: ["pages"] });
      toast.success("Страница импортирована из архива");
      setImportOpen(false);
      setName("");
      setSlug("");
      setCapturesCredentials(false);
      navigate(`/pages/${page.id}/edit`);
    },
    onError: (err) =>
      toast.error(errorMessage(err, "Не удалось импортировать архив")),
  });

  const duplicateMutation = useMutation({
    mutationFn: (id: string) =>
      api
        .post<LandingPage>(`/pages/${id}/duplicate`)
        .then((r) => r.data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["pages"] });
      toast.success("Страница продублирована");
    },
    onError: (err) =>
      toast.error(errorMessage(err, "Не удалось продублировать страницу")),
  });

  const archiveMutation = useMutation({
    mutationFn: ({ id, restore }: { id: string; restore: boolean }) =>
      (restore
        ? api.patch<LandingPage>(`/pages/${id}`, { isArchived: false })
        : api.post<LandingPage>(`/pages/${id}/archive`)
      ).then((r) => r.data),
    onSuccess: (_page, { restore }) => {
      queryClient.invalidateQueries({ queryKey: ["pages"] });
      toast.success(
        restore
          ? "Страница восстановлена из архива"
          : "Страница отправлена в архив",
      );
    },
    onError: (err, { restore }) =>
      toast.error(
        errorMessage(
          err,
          restore
            ? "Не удалось восстановить страницу"
            : "Не удалось отправить страницу в архив",
        ),
      ),
  });

  const replaceArchiveMutation = useMutation({
    mutationFn: ({ id, file }: { id: string; file: File }) => {
      const form = new FormData();
      form.append("file", file);
      return api
        .post<LandingPage>(`/pages/${id}/replace-archive`, form)
        .then((r) => r.data);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["pages"] });
      toast.success("Архив страницы заменён");
    },
    onError: (err) =>
      toast.error(errorMessage(err, "Не удалось заменить архив")),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => api.delete(`/pages/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["pages"] });
      toast.success("Страница удалена");
    },
    onError: (err) =>
      toast.error(errorMessage(err, "Не удалось удалить страницу")),
  });

  return (
    <div className="flex flex-col gap-6">
      <input
        ref={replaceInputRef}
        type="file"
        accept=".zip,application/zip"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          const page = replacePage;
          e.target.value = "";
          setReplacePage(null);
          if (file && page) {
            replaceArchiveMutation.mutate({ id: page.id, file });
          }
        }}
      />
      <PageHeader
        title="Страницы для писем"
        description="Страницы, на которые ведут ссылки из писем. По умолчанию сохраняется только факт отправки формы."
        actions={
          <>
            <ReportButton type="pages" label="Отчёт по страницам" />
            {canManage && (
            <>
            <Dialog open={importOpen} onOpenChange={setImportOpen}>
              <DialogTrigger
                render={
                  <Button variant="outline">
                    <FileArchive className="size-4" />
                    Импорт ZIP
                  </Button>
                }
              />
              <DialogContent className="sm:max-w-[480px]">
                <DialogHeader>
                  <DialogTitle>Импорт страницы из ZIP-архива</DialogTitle>
                </DialogHeader>
                <div className="flex flex-col gap-3">
                  <p className="text-sm text-muted-foreground">
                    В корне архива (или в единственной корневой папке) должен
                    быть <code>index.html</code>; CSS/JS/картинки/шрифты
                    подключаются относительными путями. До 10 МБ, 300 файлов, 20
                    МБ распакованных данных.
                  </p>
                  <div className="flex flex-col gap-2">
                    <Label htmlFor="zip-name">Название</Label>
                    <Input
                      id="zip-name"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder="Например: Портал входа"
                    />
                  </div>
                  <div className="flex flex-col gap-2">
                    <Label htmlFor="zip-slug">Адрес (slug)</Label>
                    <Input
                      id="zip-slug"
                      value={slug}
                      onChange={(e) => setSlug(e.target.value.toLowerCase())}
                      placeholder="portal-login"
                    />
                  </div>
                  <div className="flex flex-col gap-2">
                    <Label htmlFor="zip-file">ZIP-архив</Label>
                    <Input
                      id="zip-file"
                      ref={fileRef}
                      type="file"
                      accept=".zip,application/zip"
                    />
                  </div>
                  <div className="flex items-center gap-2">
                    <Switch
                      checked={formEnabled}
                      onCheckedChange={setFormEnabled}
                    />
                    <Label>Отслеживать отправку формы</Label>
                  </div>
                  <div className="flex items-center gap-2">
                    <Switch
                      checked={capturesCredentials}
                      onCheckedChange={setCapturesCredentials}
                    />
                    <Label>
                      Сохранять введённые значения (шифрованно, opt-in)
                    </Label>
                  </div>
                  <Button
                    onClick={() => {
                      const file = fileRef.current?.files?.[0];
                      if (!file) {
                        toast.error("Выберите ZIP-файл");
                        return;
                      }
                      if (
                        !name.trim() ||
                        !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug)
                      ) {
                        toast.error(
                          "Укажите название и корректный slug (a-z, 0-9, дефис)",
                        );
                        return;
                      }
                      importMutation.mutate(file);
                    }}
                    disabled={importMutation.isPending}
                  >
                    <Upload className="size-4" />{" "}
                    {importMutation.isPending ? "Импорт…" : "Импортировать"}
                  </Button>
                </div>
              </DialogContent>
            </Dialog>
            <Button nativeButton={false} render={<Link to="/pages/new" />}>
              <Plus className="size-4" />
              Новая страница
            </Button>
            </>
            )}
          </>
        }
      />

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="active">Активные ({activePages.length})</TabsTrigger>
          <TabsTrigger value="archived">Архив ({archivedPages.length})</TabsTrigger>
        </TabsList>
      </Tabs>

      {error && (
        <p className="rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm text-destructive">
          {errorMessage(error, "Не удалось загрузить страницы")}
        </p>
      )}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {isLoading && <p className="text-muted-foreground">Загрузка…</p>}
        {!isLoading && !error && visiblePages.length === 0 && (
          <p className="text-muted-foreground">
            {tab === "archived"
              ? "В архиве пока нет страниц."
              : "Активных страниц пока нет — создайте первую или восстановите из архива."}
          </p>
        )}
        {!error && visiblePages.map((page) => (
          <Card
            key={page.id}
            className="flex h-full flex-col overflow-hidden transition-colors hover:border-primary/40"
          >
            <Link to={`/pages/${page.id}/edit`} className="block">
              <div className="flex aspect-video items-center justify-center border-b bg-muted">
                {page.screenshotPath ? (
                  <PageScreenshotImage pageId={page.id} name={page.name} />
                ) : (
                  <FileText className="size-8 text-muted-foreground" />
                )}
              </div>
            </Link>
            <CardHeader className="flex flex-row items-start justify-between pb-2">
              <CardTitle
                className="min-w-0 truncate text-base"
                title={page.name}
              >
                {page.name}
              </CardTitle>
            </CardHeader>
            <CardContent className="flex flex-1 flex-col gap-3">
              <code
                className="truncate text-sm text-muted-foreground"
                title="Открывается по ссылке из письма (с подписанным токеном)"
              >
                /lp/{page.slug}?token=…
              </code>
              <div className="flex flex-wrap gap-1">
                {page.isArchived && (
                  <Badge variant="secondary" className="gap-1">
                    <Archive className="size-3" />
                    Архив
                  </Badge>
                )}
                <Badge variant={page.formEnabled ? "default" : "secondary"}>
                  {page.formEnabled ? "С отслеживанием формы" : "Без формы"}
                </Badge>
                {page.capturesCredentials && (
                  <Badge className="gap-1 bg-warning text-warning-foreground">
                    <ShieldAlert className="size-3" />
                    Захват значений
                  </Badge>
                )}
                {page.domainId && (
                  <Badge variant="outline" className="gap-1">
                    <Globe className="size-3" />
                    Свой домен
                  </Badge>
                )}
              </div>
              <div className="mt-auto flex flex-col gap-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Link
                    to={`/pages/${page.id}/edit`}
                    className="inline-flex min-h-11 items-center text-sm text-primary hover:underline"
                  >
                    Редактировать
                  </Link>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="min-h-11"
                    onClick={() =>
                      void downloadFile(
                        `/pages/${page.id}/export-archive`,
                        `${page.slug}.zip`,
                      ).catch(() =>
                        toast.error("Не удалось экспортировать архив"),
                      )
                    }
                  >
                    <Download className="size-3.5" /> ZIP
                  </Button>
                </div>
                {canManage && (
                  <div className="flex flex-wrap gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      className="min-h-11"
                      disabled={duplicateMutation.isPending}
                      onClick={() => duplicateMutation.mutate(page.id)}
                    >
                      <Copy className="size-3.5" /> Дублировать
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      className="min-h-11"
                      disabled={archiveMutation.isPending}
                      onClick={() =>
                        archiveMutation.mutate({
                          id: page.id,
                          restore: page.isArchived,
                        })
                      }
                    >
                      {page.isArchived ? (
                        <>
                          <ArchiveRestore className="size-3.5" />{" "}
                          Восстановить
                        </>
                      ) : (
                        <>
                          <Archive className="size-3.5" /> В архив
                        </>
                      )}
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      className="min-h-11"
                      disabled={replaceArchiveMutation.isPending}
                      title="Заменить HTML и ассеты из ZIP-архива; страница останется в архиве/активной как сейчас"
                      onClick={() => {
                        setReplacePage(page);
                        replaceInputRef.current?.click();
                      }}
                    >
                      <Upload className="size-3.5" /> Заменить ZIP
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="min-h-11 text-destructive hover:text-destructive"
                      disabled={deleteMutation.isPending}
                      onClick={() => {
                        if (
                          confirm(
                            `Удалить страницу «${page.name}»? Это действие нельзя отменить.`,
                          )
                        ) {
                          deleteMutation.mutate(page.id);
                        }
                      }}
                    >
                      <Trash2 className="size-3.5" /> Удалить
                    </Button>
                  </div>
                )}
              </div>
            </CardContent>
          </Card>
        ))}
      </div>
    </div>
  );
}

// Скриншот защищён правом content:read и сессией Bearer — грузим через axios
// как Blob и переводим в data URL. В отличие от blob-URL data URL не требует revoke
// и не «протухает» в кэше React Query при размонтировании/скрытии эффектов React.
function PageScreenshotImage({ pageId, name }: { pageId: string; name: string }) {
  const { data: dataUrl, isError } = useQuery({
    queryKey: ["pages", pageId, "screenshot"],
    queryFn: async () => {
      const res = await api.get<Blob>(`/pages/${pageId}/screenshot`, {
        responseType: "blob",
      });
      return await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () =>
          reject(reader.error ?? new Error("Не удалось прочитать превью"));
        reader.readAsDataURL(res.data);
      });
    },
    staleTime: 5 * 60 * 1000,
  });

  if (!dataUrl || isError) {
    return <FileText className="size-8 text-muted-foreground" />;
  }
  return (
    <img
      src={dataUrl}
      alt={`Превью страницы ${name}`}
      className="h-full w-full object-cover object-top"
    />
  );
}
