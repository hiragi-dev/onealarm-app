import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"

export function VersionStatus({ version }: { version: string }) {
    return (
        <div className="space-y-4">
            <Card className="gap-4">
                <CardHeader>
                    <CardTitle>バージョン情報</CardTitle>
                </CardHeader>
                <CardContent className="space-y-5">
                    <p>{version}</p>
                </CardContent>
            </Card>
        </div>
    )
}
