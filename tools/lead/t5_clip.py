import subprocess, sys, numpy as np
SR=48000
for name in ("141245_581937-hq","141240_581937-hq"):
    raw = subprocess.run(["ffmpeg","-v","error","-i",f"assets-raw/audio/engine/{name}.ogg","-f","f32le","-ac","2","-ar",str(SR),"-"],capture_output=True,check=True).stdout
    x = np.frombuffer(raw,np.float32).reshape(-1,2)
    print(name, "peak L %.3f R %.3f" % (abs(x[:,0]).max(), abs(x[:,1]).max()))
    w = 5*SR
    rows=[]
    for i in range(0,len(x),w):
        seg = x[i:i+w]
        cl = (np.abs(seg)>0.97).mean(axis=0)*100
        # flat-top runs: 3+ consecutive samples within 0.5% of the window's max
        rms = 20*np.log10(np.sqrt((seg**2).mean(axis=0))+1e-9)
        rows.append("%3d-%3ds  rms L %5.1f R %5.1f  >0.97: L %.3f%% R %.3f%%  peak L %.2f R %.2f" % (i//SR, min(len(x),i+w)//SR, rms[0], rms[1], cl[0], cl[1], abs(seg[:,0]).max(), abs(seg[:,1]).max()))
    print("\n".join(rows))
