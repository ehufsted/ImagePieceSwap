clear all
close all
clc

% divide Target image into many sections, based on voronoi color-space.
%  this should split at edges, etc.

% identify positions via convolution of the matching source regions for
%  each section.

% future work:
% try to merge sections, until you have the desired number of sections.


matchColorHistograms = 1;
nPatches = 60;
useLloyds = 1; % Voronoi color-space, or gridded in space

rSimplify = 1;
disallowReuse = 1;

%%  load images
nxT = 150; % optimization size
nxTO = 300; % output size
nxS = nxT*2; % too small, and there are overlap issues

% imT = double(imread('colorwheel.png'))/255;
% imT = double(imread('lena.bmp'))/255;
% imT = double(imread('monalisa.jpg'))/255;
% imT = double(imread('monetSunflower.jpg'))/255;
% imT = double(imread('pearlEarring.jpg'))/255;
% imT = double(imread('skull.png'))/255;
% imT = double(imread('skullBlack.png'))/255;
imT = double(imread('starryNight.jpg'))/255;
% imT = double(imread('temple.jpg'))/255;
% imT = double(imread('selfie.png'))/255;


% imS = double(imread('colorwheel.png'))/255;
% imS = double(imread('lena.bmp'))/255;
% imS = double(imread('monalisa.jpg'))/255;
% imS = double(imread('monetSunflower.jpg'))/255;
% imS = double(imread('iceland1.jpg'))/255;
% imS = double(imread('egypt1.jpg'))/255;
% imS = double(imread('sunsetTracks.jpg'))/255;
% imS = double(imread('skullBlack.png'))/255;
% imS = double(imread('starryNight.jpg'))/255;
imS = double(imread('marble3.jpg'))/255;
% imS = double(imread('skull.png'))/255;
% imS = double(imread('temple.jpg'))/255;

imS2 = double(imread('marble.jpg'))/255;
imS2 = imresize(imS2,size(imS,2)/size(imS2,2));
imS = [imS; imS2];
imS2 = double(imread('marble2.jpg'))/255;
imS2 = imresize(imS2,size(imS,2)/size(imS2,2));
imS = [imS; imS2];

% im2 = rot90(im2);
if (size(imT,1)>size(imT,2)) && (size(imS,1)<size(imS,2))
    imS = imrotate(imS,90);
end
if (size(imT,1)<size(imT,2)) && (size(imS,1)>size(imS,2))
    imS = imrotate(imS,90);
end

imTOrig = imresize(imT,nxTO/size(imT,2));
imSOrig = imS;


% nyT = round(size(imT,1)*nxT/size(imT,2)/wPatch)*wPatch;
nxT = round(nxT/2)*2;
nyT = round(size(imT,1)*nxT/size(imT,2)/2)*2;


imT = imresize(imT,[nyT nxT]);

nxS = round(nxS);
imS = imresize(imS,round(nxS*[size(imS,1)/size(imS,2) 1]));
[nyS,nxS,~] = size(imS);

[nyTO,nxTO,~] = size(imTOrig);
imSOrig = imresize(imSOrig,round([nxTO*nyS/nxT nxTO*nxS/nxT]));


imS0 = imS;
if matchColorHistograms
    methodNumber = 2;
    imS = paletteSwap( imT,imS,methodNumber, 'lab' );
    disp('matched colors')
end

[XT,YT] = meshgrid(1:nxT,1:nyT);


%% do RGB Lloyd's algorithm, with k-means++ initialization
%   in voronoi color-space:


Lref = sqrt(nxT*nyT/nPatches);
wtPos = 1/Lref*0.5;
wts = [[1 1]*wtPos [1 1 1]];

imTR = imT(:,:,1);
imTG = imT(:,:,2);
imTB = imT(:,:,3);
if useLloyds
    v = rand(nPatches,5);
    v(:,1) = v(:,1)*(nxT-1)+1;
    v(:,2) = v(:,2)*(nyT-1)+1;

    nIterVor = 50;

    % k-means++ initialization
    D = XT*0+10000;
    for iPatch = 1:nPatches

        if iPatch==1
            i = randi(numel(XT));
        else
            [~,i] = max(D(:));
        end
        v(iPatch,:) = [XT(i) YT(i) imTR(i) imTG(i) imTB(i)];

    %     Dnew= sum((repmat(data(i,:),[size(data,1) 1])-data).^2,2);
        Dnew = wts(1)*(XT-v(iPatch,1)).^2+...
                wts(2)*(YT-v(iPatch,2)).^2+...
                wts(3)*(imTR-v(iPatch,3)).^2+...
                wts(4)*(imTG-v(iPatch,4)).^2+...
                wts(5)*(imTB-v(iPatch,5)).^2;
        D = min(D,Dnew);
    %     disp(mean(D(:)))
    end

%     addpath('D:\Dropbox\Fun\writeups\voronoi\code')
    patchMap = XT*0;
    for i=1:nIterVor
        patchMapPrev = patchMap;
        [ patchMap, r ] = voronoiLabeledRGB( v,XT,YT,imTR,imTG,imTB,wts, 0 );
        for iPatch = 1:nPatches
            inds = patchMap==iPatch;
            if sum(inds)==0
                v(iPatch,:) = rand(1,5);
                v(iPatch,1) = v(iPatch,1)*(nxT-1)+1;
                v(iPatch,2) = v(iPatch,2)*(nyT-1)+1;
            else
                v(iPatch,1) = mean(XT(inds));
                v(iPatch,2) = mean(YT(inds));
                v(iPatch,3) = mean(imTR(inds));
                v(iPatch,4) = mean(imTG(inds));
                v(iPatch,5) = mean(imTB(inds));
            end
        end
        if patchMapPrev==patchMap
            break
        end
        if mod(i,10)==1
            imagesc(patchMap)
            drawnow
        end
    end
else
    n2 = round(sqrt(nPatches*nxT/nyT));
    n1 = ceil(nPatches/n2);
    [xv,yv] = meshgrid(linspace(1,nxT,n2),linspace(1,nyT,n1));
    xv = nxT/(n2*2)+xv*(n2-1)/n2;
    yv = nyT/(n1*2)+yv*(n1-1)/n1;
    nPatches = numel(xv);
    v = zeros(nPatches,5);
    v(:,1) = xv(:);
    v(:,2) = yv(:);
    [ patchMap, r ] = voronoiLabeledRGB( v,XT,YT,imTR,imTG,imTB,wts.*[1 1 0 0 0], 0 );
    for i=1:nPatches
        inds = patchMap==i;
        v(i,3) = mean(imTR(inds));
        v(i,4) = mean(imTG(inds));
        v(i,5) = mean(imTB(inds));
    end
    [ patchMap, r ] = voronoiLabeledRGB( v,XT,YT,imTR,imTG,imTB,wts, 0 );
end

%% simplify the patch map


% re-sort the patches to number out from the center.
[~,iSort] = sort((v(:,1)-nxT/2).^2+(v(:,2)-nyT/2).^2);
[~,iSort2] = sort(iSort);
patchMap = iSort2(patchMap);

nSimplifyPasses = 1;
filt2 = fspecial('gaussian',rSimplify*6+1,rSimplify); % mask blur
for iP = 1:nSimplifyPasses
    f = zeros(nyT,nxT,nPatches);
    for i=1:nPatches
        f(:,:,i) = imfilter((patchMap==i)*1.0,filt2,'replicate');
    end
    [~,patchMap] = max(f,[],3);
end


%%
valMax = 1e6;

nIter = 100;
drawEveryNFrames = 50;


estimatePatchPos = 1; % in a very broad way
smarterGuess = 1; % if individually, find an open space

optimizeIndep = 1;% if simultaneously.

patchPos = rand(nPatches,3); % x,y,t
patchPos(:,1) = patchPos(:,1)*(nxS-1)+1;
patchPos(:,2) = patchPos(:,2)*(nyS-1)+1;
patchPos(:,3) = patchPos(:,3)*2*pi;



stepSizes = linspace(1/4,0,nIter);
initStepSpaceND = 1;
initStepAngleND = 0.5;

valExclude = 10000;
optimizeSimultaneously = 0; % bad idea. 

clip = @(x,xmin,xmax) max(min(x,xmax),xmin);
newVal = @(i,s,iMax) rand(size(i)).*(clip(i+s,1,iMax)-clip(i-s,1,iMax))+clip(i-s,1,iMax);


% make an initial guess for the patches, based on average color
if estimatePatchPos
    imSSmall = imresize(imS,Lref/min(nxS,nyS));
    [XSS,YSS] = meshgrid(linspace(1,nxS,size(imSSmall,2)),...
                         linspace(1,nyS,size(imSSmall,1)));
    for iPatch = 1:nPatches
        indsP = find(patchMap==iPatch);
        vP = mean([imTR(indsP) imTG(indsP) imTB(indsP)]);
        err = (imSSmall(:,:,1)-vP(1)).^2+...
              (imSSmall(:,:,2)-vP(2)).^2+...
              (imSSmall(:,:,3)-vP(3)).^2;
        [~,iMin] = min(err(:));
        patchPos(iPatch,1) = XSS(iMin);
        patchPos(iPatch,2) = YSS(iMin);
        patchPos(iPatch,3) = 0;
        
        if ~optimizeIndep
            [i1,i2,~] = ind2sub(size(imSSmall),iMin);
            imSSmall(i1,i1,:) = valMax;
        end
    end
end
patchPos0 = patchPos;


patchErrs = zeros(nPatches,1);

patchPosBest = patchPos0;
patchPosHist = zeros(nPatches,nIter,3);
errHist = zeros(nPatches,nIter);
errHistBest = zeros(nPatches,nIter);
imEst = imT*0;



if optimizeSimultaneously
    for iIter = 1:nIter
        imS2 = imS;
    % for iIter = 1:20
        % perturb the patchPos
        patchPos = patchPosBest;
        if iIter>1
            patchPos(:,1) = newVal(patchPos(:,1),nxS*initStepSpaceND*stepSizes(iIter),nxS);
            patchPos(:,2) = newVal(patchPos(:,2),nyS*initStepSpaceND*stepSizes(iIter),nyS);
            patchPos(:,3) = patchPos(:,3)+(rand(nPatches,1)*2-1)*2*pi*initStepAngleND*stepSizes(iIter);
        end
        disp(patchPos(iPatch,3))

        subplot(2,2,2)
        hold off
        plot(1,1)
        hold on



        for iPatch=1:nPatches
    %     for iPatch=4
            indsP = find(patchMap==iPatch);
            xP = XT(indsP);
            yP = YT(indsP);
            mxP = mean(xP);
            myP = mean(yP);

            xP2 = xP-mxP;
            yP2 = yP-myP;
            vP = [imTR(indsP) imTG(indsP) imTB(indsP)];


            % transform to source coords
            t = patchPos(iPatch,3);
            xPS = patchPos(iPatch,1)+xP2*cos(t)-yP2*sin(t);
            yPS = patchPos(iPatch,2)+xP2*sin(t)+yP2*cos(t);

            % clip to bounds
            boundsXPS = [min(xPS) max(xPS)];
            boundsYPS = [min(yPS) max(yPS)];
    %         disp(boundsXPS./nxS)
    %         disp(boundsYPS./nyS)
            if boundsXPS(1)<1
                xPS = xPS-boundsXPS(1)+1;
                patchPos(1) = patchPos(1)-boundsXPS(1)+1;
                boundsXPS = boundsXPS-boundsXPS(1)+1;
            end
            if boundsYPS(1)<1
                yPS = yPS-boundsYPS(1)+1;
                patchPos(2) = patchPos(2)-boundsYPS(1)+1;
                boundsYPS = boundsYPS-boundsYPS(1)+1;
            end
            if boundsXPS(2)>nxS
                xPS = xPS-boundsXPS(2)+nxS;
                patchPos(1) = patchPos(1)-boundsXPS(2)+nxS;
                boundsXPS = boundsXPS-boundsXPS(2)+nxS;
            end
            if boundsYPS(2)>nyS
                yPS = yPS-boundsYPS(2)+nyS;
                patchPos(2) = patchPos(2)-boundsYPS(2)+nyS;
                boundsYPS = boundsYPS-boundsYPS(2)+nyS;
            end

    %         disp(boundsXPS./nxS)
    %         disp(boundsYPS./nyS)

            % sample from Source
            vPS = zeros(size(vP));
            vPS(:,1) = interp2(imS2(:,:,1),xPS,yPS);
            vPS(:,2) = interp2(imS2(:,:,2),xPS,yPS);
            vPS(:,3) = interp2(imS2(:,:,3),xPS,yPS);
            vPS(~isfinite(vPS)) = valMax;

            if disallowReuse
                xPS2 = clip(round(xPS),1,nxS);
                yPS2 = clip(round(yPS),1,nyS);
        %         for ic=1:3
                indS = sub2ind(size(imS2),yPS2, xPS2, ones(size(xPS2)));
                imS2(indS) = valExclude;
            end



            newErr = sum((vPS(:)-vP(:)).^2);
            errHist(iPatch,iIter) = newErr;

            subplot(2,2,2)
            plot(xPS,yPS)
            axis([1 nxS 1 nyS])

            if optimizeIndep
                if iIter==1
                    patchErrs(iPatch) = newErr;
                    for ic=1:3
                        imTemp = imEst(:,:,ic);
                        imTemp(indsP) = vPS(:,ic);
                        imEst(:,:,ic) = imTemp;
                    end
                else
                    if newErr<patchErrs(iPatch)
                        patchErrs(iPatch) = newErr;
                        patchPosBest(iPatch,:) = patchPos(iPatch,:);

                        for ic=1:3
                            imTemp = imEst(:,:,ic);
                            imTemp(indsP) = vPS(:,ic);
                            imEst(:,:,ic) = imTemp;
                        end
                    end
                end
            else
                patchErrs(iPatch) = newErr;
                for ic=1:3
                    imTemp = imEst(:,:,ic);
                    imTemp(indsP) = vPS(:,ic);
                    imEst(:,:,ic) = imTemp;
                end
            end
        end

        if iIter==1
            gotBetter = 1;
        else
            gotBetter = sum(errHist(:,iIter))<sum(errHistBest(:,iIter-1));
        end

        if gotBetter
            errHistBest(:,iIter)= patchErrs;
            if ~optimizeIndep
                patchPosBest = patchPos;
            end
        else
            errHistBest(:,iIter)= errHistBest(:,iIter-1);
        end

        patchPosHist(:,iIter,:) = patchPos;
        drawnow

        if iIter>1 && gotBetter
            subplot(2,2,1)
            imshow(imEst)



            subplot(2,1,2)
            semilogy(1:iIter,sum(errHist(:,1:iIter)),...
                1:iIter,sum(errHistBest(:,1:iIter)))
    %         ylim([0 1000])
        %          1:nIter,errHistBest(1;)
            drawnow
        end
    end
end


errHist = zeros(nPatches,nIter);
if ~optimizeSimultaneously
    imS2 = imS;
    imS2Best = imS2; % to carry over the mask.
    
    
    for iPatch=1:nPatches
        indsP = find(patchMap==iPatch);
        xP = XT(indsP);
        yP = YT(indsP);
        mxP = mean(xP);
        myP = mean(yP);

        xP2 = xP-mxP;
        yP2 = yP-myP;
        vP = [imTR(indsP) imTG(indsP) imTB(indsP)];
            
        % make a smarter initial guess.
        if smarterGuess
            rFilt = round( sqrt(max(xP2.^2+yP2.^2)) );
%             rFilt = round(sqrt((max(xP)-min(xP)).^2+(max(yP)-min(yP)).^2));
            imS2f = imfilter(imS2,fspecial('disk',rFilt));
            imS2f(1:rFilt,:) = valMax;
            imS2f(:,1:rFilt,:) = valMax;
            imS2f(nyS-rFilt:nyS,:) = valMax;
            imS2f(:,nxS-rFilt:nxS,:) = valMax;
            imS2Prev = imS2;
            errInit = (imS2f(:,:,1)-mean(vP(:,1))).^2+...
                      (imS2f(:,:,2)-mean(vP(:,2))).^2+...
                      (imS2f(:,:,3)-mean(vP(:,3))).^2;
            [~,iMin] = min(errInit(:));
            [iy,ix] = ind2sub(size(errInit),iMin);
            patchPosBest(iPatch,1:2) = [ix iy];
            
        end

        for iIter = 1:nIter
            imS3 = imS2;
            % perturb the patchPos
            patchPos(iPatch,:) = patchPosBest(iPatch,:);
            if iIter>1
                patchPos(iPatch,1) = newVal(patchPos(iPatch,1),nxS*initStepSpaceND*stepSizes(iIter),nxS);
                patchPos(iPatch,2) = newVal(patchPos(iPatch,2),nyS*initStepSpaceND*stepSizes(iIter),nyS);
                patchPos(iPatch,3) = patchPos(iPatch,3)+(rand(1)*2-1)*2*pi*initStepAngleND*stepSizes(iIter);
            end

            subplot(2,2,2)
            hold off
            plot(1,1)
            hold on

            
            % transform to source coords
            t = patchPos(iPatch,3);
            xPS = patchPos(iPatch,1)+xP2*cos(t)-yP2*sin(t);
            yPS = patchPos(iPatch,2)+xP2*sin(t)+yP2*cos(t);

            % clip to bounds
            boundsXPS = [min(xPS) max(xPS)];
            boundsYPS = [min(yPS) max(yPS)];
    %         disp(boundsXPS./nxS)
    %         disp(boundsYPS./nyS)
            if boundsXPS(1)<1
                xPS = xPS-boundsXPS(1)+1;
                patchPos(iPatch,1) = patchPos(iPatch,1)-boundsXPS(1)+1;
                boundsXPS = boundsXPS-boundsXPS(1)+1;
            end
            if boundsYPS(1)<1
                yPS = yPS-boundsYPS(1)+1;
                patchPos(iPatch,2) = patchPos(iPatch,2)-boundsYPS(1)+1;
                boundsYPS = boundsYPS-boundsYPS(1)+1;
            end
            if boundsXPS(2)>nxS
                xPS = xPS-boundsXPS(2)+nxS;
                patchPos(iPatch,1) = patchPos(iPatch,1)-boundsXPS(2)+nxS;
                boundsXPS = boundsXPS-boundsXPS(2)+nxS;
            end
            if boundsYPS(2)>nyS
                yPS = yPS-boundsYPS(2)+nyS;
                patchPos(iPatch,2) = patchPos(iPatch,2)-boundsYPS(2)+nyS;
                boundsYPS = boundsYPS-boundsYPS(2)+nyS;
            end

    %         disp(boundsXPS./nxS)
    %         disp(boundsYPS./nyS)

            % sample from Source
            vPS = zeros(size(vP));
            vPS(:,1) = interp2(imS3(:,:,1),xPS,yPS);
            vPS(:,2) = interp2(imS3(:,:,2),xPS,yPS);
            vPS(:,3) = interp2(imS3(:,:,3),xPS,yPS);
            vPS(~isfinite(vPS)) = valMax;

            if disallowReuse
                xPS2 = clip(round(xPS),1,nxS);
                yPS2 = clip(round(yPS),1,nyS);
                for ic=1:3
                    indS = sub2ind(size(imS3),yPS2, xPS2, ic+zeros(size(xPS2)));
                    imS3(indS) = valMax;
                end
            end

            newErr = sum((vPS(:)-vP(:)).^2);
            errHist(iPatch,iIter) = newErr;

            if iIter==1 || newErr < errBest
                errBest = newErr;
                patchPosBest(iPatch,:) = patchPos(iPatch,:);
                imS2Best = imS3;
                for ic=1:3
                    imTemp = imEst(:,:,ic);
                    imTemp(indsP) = vPS(:,ic);
                    imEst(:,:,ic) = imTemp;
                end
            end

            
            if mod(iIter,drawEveryNFrames)==0
                subplot(2,2,1)
                imshow(imEst)
                
                subplot(2,2,2)
                imagesc(imS2Best/2)
%                 hold on
%                 plot(patchPosBest(1:iPatch,1),patchPosBest(1:iPatch,2),'ro')
%                 hold off
                axis equal ij
    %             axis([1 nxS 1 nyS])
                
                subplot(2,1,2)
                semilogy(errHist(iPatch,1:iIter),'.')
                drawnow
            end
        end
        imS2 = imS2Best;
    end
end
    
subplot(2,2,2)
imagesc(imS2Best);axis equal ij
patchPos=patchPosBest;
%% reconstruct the full resolution version


[nySO,nxSO,~] = size(imSOrig);
[nyTO,nxTO,~] = size(imTOrig);
[XTO,YTO] = meshgrid(1:nxTO,1:nyTO);

clip = @(x,xmin,xmax) max(min(x,xmax),xmin);
imEstFull = imTOrig*0;

% patchMapO = imresize(patchMap,[nyTO nxTO],'nearest');
% 
% 
% %%
f2 = zeros(nyTO,nxTO,nPatches);

for i=1:nPatches
    f2(:,:,i) = imresize(f(:,:,i),[nyTO,nxTO]);
end
[~,patchMapO] = max(f2,[],3);
%%
% nSimplifyPasses = 2;
% filt3 = fspecial('gaussian',rSimplify*4+1,rSimplifyO); % mask blur

% for iP = 1:nSimplifyPasses
%     f = zeros(nyTO,nxTO,nPatches);
%     for i=1:nPatches
%         f(:,:,i) = imfilter((patchMapO==i)*1.0,filt3,'replicate');
%     end
%     [~,patchMapO] = max(f,[],3);
% end


% figure(3)
% subplot(2,1,1)
% hold off
% imagesc(imS2Best)
% hold on
% 
% subplot(2,1,2)
% hold off
% imagesc(imSOrig)
% hold on


for iPatch=1:nPatches
    
    indsP = find(patchMap==iPatch);
    xP = XT(indsP);
    yP = YT(indsP);
    mxP = mean(xP);
    myP = mean(yP);
%     xP2 = xP-mxP;
%     yP2 = yP-myP;
    
%     t = patchPos(iPatch,3);
%     x0 = patchPos(iPatch,1);
%     y0 = patchPos(iPatch,2);
%     xPS = x0+xP2*cos(t)-yP2*sin(t);
%     yPS = y0+xP2*sin(t)+yP2*cos(t);
%     figure(3)
%     subplot(2,1,1)
%     plot(xPS,yPS,'b.')
    
    
    mxP = mxP*(nxSO-1)/(nxS-1)+1;
    myP = myP*(nxSO-1)/(nxS-1)+1;
    
    
    indsP = find(patchMapO==iPatch);
    xP = XTO(indsP);
    yP = YTO(indsP);
    

    xP2 = xP-mxP;
    yP2 = yP-myP;


    % transform to source coords
    t = patchPos(iPatch,3);
    x0 = patchPos(iPatch,1)*(nxSO-1)/(nxS-1)+1;
    y0 = patchPos(iPatch,2)*(nySO-1)/(nyS-1)+1;
    xPS = x0+xP2*cos(t)-yP2*sin(t);
    yPS = y0+xP2*sin(t)+yP2*cos(t);
    xPS = clip(xPS,1,nxSO);
    yPS = clip(yPS,1,nySO);

    % sample from Source
    vPS = zeros(numel(xPS),3);
    vPS(:,1) = interp2(imSOrig(:,:,1),xPS,yPS);
    vPS(:,2) = interp2(imSOrig(:,:,2),xPS,yPS);
    vPS(:,3) = interp2(imSOrig(:,:,3),xPS,yPS);
    vPS(~isfinite(vPS)) = valMax;

    for ic=1:3
        imTemp = imEstFull(:,:,ic);
        imTemp(indsP) = vPS(:,ic);
        imEstFull(:,:,ic) = imTemp;
    end
    figure(2)
    imshow(imEstFull)
    drawnow
    
%     figure(3)
%     subplot(2,1,2)
%     plot(xPS,yPS,'wo')
end

imshow([imTOrig imEstFull])