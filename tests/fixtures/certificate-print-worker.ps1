param(
    [Parameter(Mandatory)][string]$Source,
    [Parameter(Mandatory)][uri]$Origin,
    [Parameter(Mandatory)][string]$Profile,
    [Parameter(Mandatory)][ValidateSet('lost-claim','lost-ack','recovered-ack')][string]$Phase
)
$ErrorActionPreference='Stop'
if (!$Origin.IsLoopback -or $Origin.Scheme -ne 'http' -or $Origin.IsDefaultPort) {
    throw 'The printer worker fixture requires a disposable HTTP loopback endpoint.'
}
$fixture=Join-Path $Profile 'WorkerFixture.cs'
@"
#nullable enable
using System;
using System.IO;
using System.Net.Http;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;

namespace ParkAudio.App;

public static class WorkerFixture
{
    public static async Task Run(string phase, Uri origin, string profile)
    {
        const string device = "print-pc";
        var store = new CertificatePrintReceiptStore(profile, origin, device);
        string ledger = Path.Combine(profile, "fake-spool.txt");
        using var http = new HttpClient(new HttpClientHandler { AllowAutoRedirect = false, UseCookies = false })
            { Timeout = TimeSpan.FromSeconds(8) };
        if (phase != "recovered-ack") http.DefaultRequestHeaders.Add("X-Fixture-Drop-Response", phase);
        var worker = new CertificatePrintWorker(http, origin, device, "egprint_" + new string('A', 43), store,
            () => phase == "recovered-ack" ? throw new InvalidOperationException("Acknowledgement checked hardware") : Task.FromResult<string?>(null),
            _ => false, job =>
            {
                if (phase != "lost-ack" || File.Exists(ledger)) throw new InvalidOperationException("Duplicate or unexpected submission");
                if (job.Certificates is not { Length: 4 }) throw new InvalidOperationException("Wrong QR batch reached the printer");
                File.WriteAllText(ledger, job.Id.ToString("D"));
                return Task.FromResult(new CertificatePrintWorker.Result("submitted", "fixture accepted"));
            }, entry => File.AppendAllLines(Path.Combine(profile, "trace.jsonl"), new[]
            {
                JsonSerializer.Serialize(new { stage = entry.Stage.ToString(), jobId = entry.JobId,
                    claimId = entry.ClaimId, elapsedMs = entry.ElapsedMs, outcome = entry.Outcome })
            }));

        if (phase == "lost-claim")
        {
            await worker.SendHeartbeatAsync("ready", null, "Fixture Windows spooler", CancellationToken.None);
            await ExpectNetworkLoss(worker);
            if (store.Read()?.ClaimId is not Guid claim || File.Exists(ledger)) throw new InvalidOperationException("Missing durable claim");
            Console.WriteLine("claim=" + claim.ToString("D"));
            return;
        }

        if (phase == "lost-ack")
        {
            if (store.Read()?.ClaimId is not Guid claim) throw new InvalidOperationException("No stored claim before restart");
            await worker.PollAsync(CancellationToken.None);
            if (!File.Exists(ledger)) throw new InvalidOperationException("Recovered job did not reach the fake spooler");
            await ExpectNetworkLoss(worker);
            if (store.Read()?.Outcome != "submitted") throw new InvalidOperationException("Submission receipt was lost");
            Console.WriteLine("claim=" + claim.ToString("D") + " job=" + File.ReadAllText(ledger));
            return;
        }

        if (store.Read()?.Outcome != "submitted") throw new InvalidOperationException("No stored acknowledgement before restart");
        store.SetReceivingEnabled(false);
        await worker.SendHeartbeatAsync("paused", null, "Fixture Windows spooler", CancellationToken.None);
        await worker.AcknowledgePendingAsync(CancellationToken.None);
        await worker.AcknowledgePendingAsync(CancellationToken.None);
        if (store.Read() is not null || store.ReceivingEnabled)
            throw new InvalidOperationException("Result did not clear while receiving stayed paused.");
        Console.WriteLine("job=" + File.ReadAllText(ledger) + " receiving=paused");
    }

    private static async Task ExpectNetworkLoss(CertificatePrintWorker worker)
    {
        try { await worker.PollAsync(CancellationToken.None); }
        catch (HttpRequestException) { return; }
        throw new InvalidOperationException("Expected the server response to be dropped");
    }
}
"@ | Set-Content -LiteralPath $fixture -Encoding utf8
Add-Type -Path (Join-Path $Source 'CertificatePrintReceiptStore.cs'),(Join-Path $Source 'CertificatePrintWorker.cs'),$fixture
[ParkAudio.App.WorkerFixture]::Run($Phase,$Origin,$Profile).GetAwaiter().GetResult()
"process=$PID phase=$Phase"
