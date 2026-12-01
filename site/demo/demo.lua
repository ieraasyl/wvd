-- mpv script for the homepage demo. It never plays in real time.
--
-- The file named by WVD_DEMO_MODE holds one line:
--   stop <seconds>  quit with the position at <seconds>
--   finish          let the file end naturally, as if watched to the end
--
-- Both modes hold playback paused until mpv has settled, like wvd's own real-mpv test.

local mode_path = os.getenv('WVD_DEMO_MODE')
if not mode_path then
    mp.msg.error('WVD_DEMO_MODE is not set')
    mp.commandv('quit', 3)
    return
end
local file = io.open(mode_path)
if not file then
    mp.msg.error('cannot read ' .. mode_path)
    mp.commandv('quit', 3)
    return
end
local mode, argument = file:read('*l'):match('^(%a+)%s*(%S*)$')
file:close()

-- Hooks block loading, so playback cannot start before this runs.
mp.add_hook('on_load', 50, function()
    mp.set_property_bool('pause', true)
end)

if mode == 'stop' then
    -- These files have 1 frame per second, so time-pos moves in whole seconds. Starting one
    -- second early and quitting on the frame at the target saves exactly the target.
    local target = tonumber(argument)
    local seeked, playing = false, false
    mp.register_event('file-loaded', function()
        mp.commandv('seek', target - 1, 'absolute+exact')
        seeked = true
    end)
    mp.register_event('playback-restart', function()
        if seeked and not playing then
            playing = true
            mp.set_property_bool('pause', false)
        end
    end)
    mp.observe_property('time-pos', 'number', function(_, position)
        if playing and position and position >= target then
            mp.commandv('quit')
        end
    end)
elseif mode == 'finish' then
    -- Wait a moment after the first restart so wvd has subscribed over IPC. Seeking to the end
    -- straight away let mpv exit first, and wvd saw a broken pipe.
    local started = false
    mp.register_event('playback-restart', function()
        if started then
            return
        end
        started = true
        mp.add_timeout(1, function()
            mp.commandv('seek', mp.get_property_number('duration') - 1, 'absolute+exact')
            mp.set_property_bool('pause', false)
        end)
    end)
else
    mp.msg.error('unknown mode in ' .. mode_path)
    mp.commandv('quit', 3)
end
