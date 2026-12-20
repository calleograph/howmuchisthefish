import { useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, downloadFile, errorMessage } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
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
} from "lucide-react";
import { toast } from "sonner";
import { ReportButton } from "@/components/ReportButton";
import { PageHeader } from "@/components/PageHeader";

interface LandingPage {
  id: string;
  name: string;
  slug: string;
  formEnabled: boolean;
  capturesCredentials: boolean;
  screenshotPath: string | null;
  sourceUrl: string | null;
  domainId: string | null;
  updatedAt: string;
}

export default function PagesPage() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [importOpen, setImportOpen] = useState(false);
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [formEnabled, setFormEnabled] = useState(true);
  const [capturesCredentials, setCapturesCredentials] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const { data, isLoading } = useQuery({
    queryKey: ["pages"],
    queryFn: () => api.get<LandingPage[]>("/pages").then((r) => r.data),
  });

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

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Учебные страницы"
        description="Страницы, на которые ведут ссылки из писем. По умолчанию сохраняется только факт отправки формы."
        actions={
          <>
            <ReportButton type="pages" label="Отчёт по страницам" />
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
        }
      />

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {isLoading && <p className="text-muted-foreground">Загрузка…</p>}
        {!isLoading && data?.length === 0 && (
          <p className="text-muted-foreground">
            Страниц пока нет — создайте первую.
          </p>
        )}
        {data?.map((page) => (
          <Card
            key={page.id}
            className="flex h-full flex-col overflow-hidden transition-colors hover:border-primary/40"
          >
            <Link to={`/pages/${page.id}/edit`} className="block">
              <div className="flex aspect-video items-center justify-center border-b bg-muted">
                {page.screenshotPath ? (
                  <img
                    src={`/api/pages/${page.id}/screenshot`}
                    alt={`Превью страницы ${page.name}`}
                    className="h-full w-full object-cover object-top"
                  />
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
              <div className="mt-auto flex items-center justify-between gap-2">
                <Link
                  to={`/pages/${page.id}/edit`}
                  className="text-sm text-primary hover:underline"
                >
                  Редактировать
                </Link>
                <Button
                  variant="ghost"
                  size="sm"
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
            </CardContent>
          </Card>
        ))}
      </div>
    </div>
  );
}
