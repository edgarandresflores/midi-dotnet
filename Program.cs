using System.Text.Json;
using Windows.Devices.Enumeration;
using Windows.Devices.Midi;

internal static class Program
{
    private static MidiInPort? _midiInput;

    private static readonly TaskCompletionSource Shutdown =
        new(TaskCreationOptions.RunContinuationsAsynchronously);

    [MTAThread]
    private static async Task<int> Main()
    {
        Console.CancelKeyPress += OnCancelKeyPress;

        try
        {
            var selector = MidiInPort.GetDeviceSelector();
            var devices =
                await DeviceInformation.FindAllAsync(selector);

            WriteJson(new
            {
                type = "devices",
                count = devices.Count,
                devices = devices.Select(device => new
                {
                    device.Name,
                    device.Id
                })
            });

            var candidates = devices
                .Where(device =>
                    device.Name.Contains(
                        "HX Stomp",
                        StringComparison.OrdinalIgnoreCase))
                .ToList();

            if (candidates.Count == 0)
            {
                WriteJson(new
                {
                    type = "error",
                    message =
                        "No se encontró una entrada MIDI HX Stomp."
                });

                return 2;
            }

            if (candidates.Count > 1)
            {
                WriteJson(new
                {
                    type = "warning",
                    message =
                        "Se encontraron varias entradas HX Stomp.",
                    candidates = candidates.Select(device => new
                    {
                        device.Name,
                        device.Id
                    })
                });
            }

            var endpoint = candidates[0];

            WriteJson(new
            {
                type = "opening",
                endpointName = endpoint.Name,
                endpointId = endpoint.Id
            });

            _midiInput =
                await MidiInPort.FromIdAsync(endpoint.Id);

            if (_midiInput is null)
            {
                WriteJson(new
                {
                    type = "error",
                    message =
                        "Windows enumeró el endpoint, pero no pudo abrirlo.",
                    endpointName = endpoint.Name,
                    endpointId = endpoint.Id
                });

                return 3;
            }

            _midiInput.MessageReceived +=
                OnMidiMessageReceived;

            WriteJson(new
            {
                type = "ready",
                endpointName = endpoint.Name,
                endpointId = endpoint.Id
            });

            await Shutdown.Task;

            return 0;
        }
        catch (Exception exception)
        {
            WriteJson(new
            {
                type = "error",
                message = exception.Message,
                exception = exception.GetType().FullName,
                hresult = $"0x{exception.HResult:X8}"
            });

            return 1;
        }
        finally
        {
            CloseMidiInput();
        }
    }

    private static void OnMidiMessageReceived(
        MidiInPort sender,
        MidiMessageReceivedEventArgs args)
    {
        var message = args.Message;

        switch (message.Type)
        {
            case MidiMessageType.ControlChange:
            {
                var cc =
                    (MidiControlChangeMessage)message;

                WriteJson(new
                {
                    type = "controlChange",
                    channel = (int)cc.Channel + 1,
                    controller = (int)cc.Controller,
                    value = (int)cc.ControlValue,
                    timestampMs =
                        cc.Timestamp.TotalMilliseconds
                });

                break;
            }

            case MidiMessageType.ProgramChange:
            {
                var program =
                    (MidiProgramChangeMessage)message;

                WriteJson(new
                {
                    type = "programChange",
                    channel = (int)program.Channel + 1,
                    program = (int)program.Program,
                    timestampMs =
                        program.Timestamp.TotalMilliseconds
                });

                break;
            }

            case MidiMessageType.NoteOn:
            {
                var note =
                    (MidiNoteOnMessage)message;

                WriteJson(new
                {
                    type = "noteOn",
                    channel = (int)note.Channel + 1,
                    note = (int)note.Note,
                    velocity = (int)note.Velocity,
                    timestampMs =
                        note.Timestamp.TotalMilliseconds
                });

                break;
            }

            case MidiMessageType.NoteOff:
            {
                var note =
                    (MidiNoteOffMessage)message;

                WriteJson(new
                {
                    type = "noteOff",
                    channel = (int)note.Channel + 1,
                    note = (int)note.Note,
                    velocity = (int)note.Velocity,
                    timestampMs =
                        note.Timestamp.TotalMilliseconds
                });

                break;
            }

            default:
            {
                WriteJson(new
                {
                    type = "other",
                    midiMessageType =
                        message.Type.ToString(),
                    timestampMs =
                        message.Timestamp.TotalMilliseconds
                });

                break;
            }
        }
    }

    private static void WriteJson(object value)
    {
        Console.WriteLine(
            JsonSerializer.Serialize(value));

        Console.Out.Flush();
    }

    private static void OnCancelKeyPress(
        object? sender,
        ConsoleCancelEventArgs args)
    {
        args.Cancel = true;
        Shutdown.TrySetResult();
    }

    private static void CloseMidiInput()
    {
        if (_midiInput is null)
        {
            return;
        }

        _midiInput.MessageReceived -=
            OnMidiMessageReceived;

        _midiInput.Dispose();
        _midiInput = null;
    }
}