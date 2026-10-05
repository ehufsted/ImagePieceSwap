function [ im30,imOpt0,ts1,ts2,finishedOpt ] = photomosaicFn(im1,im2, tileWidth, nTilesX, tileComparisonWidth, useRotation, useSameImage, pickFromMiddle, findOptimal, useLAB, paletteSwapParams )
%UNTITLED2 Summary of this function goes here
%   Detailed explanation goes here

% clear all
% clc
% im1 = double(imread( 'monalisa.jpg'))/255;
% im2 = double(imread( 'starryNight.jpg'))/255;
% % im1 = double(imread( 'colorwheel.png'))/255;
% paletteSwapParams = {2,'rgb'};
% % paletteSwapParams = {};
% tileWidth = 25;
% nTilesX = 12;
% tileComparisonWidth = 4;
% useRotation = 1;
% useSameImage = 0;
% pickFromMiddle = 1;
% findOptimal = 1;
% useLAB = 0;
%%


dnCompare = tileComparisonWidth;
dn = tileWidth;
ntx = nTilesX;
useMeanColor = 0;

% without matching: best result in center of greedy.
% with matching, it helps the greedy one (on average across the image)
%                and sometimes the optimal one. not always a benefit.

%%

%%
nx = dn*ntx;
nty = round(size(im2,1)/size(im2,2)*ntx);
ny = dn*nty;

if (ny>nx && size(im1,1)<size(im1,2)) || (ny<nx && size(im1,1)>size(im1,2))
    im1 = rot90(im1);
end
im1 = imresize(im1,[ny nx]);
im2 = imresize(im2,[ny nx]);

% % median filter to remove cracks, noise
% im1 = imfilter(im1,fspecial('gaussian',5,0.75),'replicate');
% im2 = imfilter(im2,fspecial('gaussian',5,0.75),'replicate');

im1(im1<0) = 0;
im2(im2<0) = 0;
im1(im1>1) = 1;
im2(im2>1) = 1;

im10 = im1;

%%

if numel(paletteSwapParams)>0
    im1 = paletteSwap( im2,im1,paletteSwapParams{1}, paletteSwapParams{2});
end

if useLAB
%     im1 = lab2UnitLab(rgb2lab(im1));
%     im2 = lab2UnitLab(rgb2lab(im2));
    im1 = rgb2lab(im1);
    im2 = rgb2lab(im2);
end



%%

ixs = 1:dn:nx;
iys = 1:dn:ny;

nix = numel(ixs);
niy = numel(iys);

% extract tiles
nt = nix*niy;
ts1 = zeros(dn,dn,3,nt);
ts2 = zeros(dn,dn,3,nt);
% and the small ones, used for comparison
ts1Small = zeros(dnCompare,dnCompare,3,nt);
ts2Small = zeros(dnCompare,dnCompare,3,nt);
ctr = 0;
for ix=1:nix
    for iy = 1:niy
        ctr = ctr+1;
        ts1(:,:,:,ctr) = im1(iys(iy)+(0:dn-1),...
                           ixs(ix)+(0:dn-1),:);
        ts2(:,:,:,ctr) = im2(iys(iy)+(0:dn-1),...
                           ixs(ix)+(0:dn-1),:);
        ts1Small(:,:,:,ctr) = imresize(ts1(:,:,:,ctr),[1 1]*dnCompare);
        ts2Small(:,:,:,ctr) = imresize(ts2(:,:,:,ctr),[1 1]*dnCompare);
    end
end


%%
finished = zeros(nt,4);


% errmap = im3*0;



if useRotation
    irMax = 4;
else
    irMax = 1;
end

if pickFromMiddle
    [Ix,Iy] = meshgrid(ixs,iys);
    Ix = Ix+dn/2;
    Iy = Iy+dn/2;
    R = (Ix-mean(Ix(:))).^2+(Iy-mean(Iy(:))).^2;
    R = R(:);
end

errMax = dn^2*3*10*nt+10^8;

tic
for i=1:nt
    i1s = find(finished(:,1)==0);
    i2s = find(finished(:,2)==0);
    
    if pickFromMiddle
        [~,iTemp] = min(R(i2s));
        i2 = i2s(iTemp);
        t2 = ts2Small(:,:,:,i2);
        
        errs = zeros(numel(i1s),irMax);
        for j = 1:numel(i1s)
            
            i1 = i1s(j);
            if useSameImage && (i1==i2)
                errs(j,:) = errMax;
            else
                t1 = ts1Small(:,:,:,i1);

                % spatial error
                for ir = 1:irMax
                    t1b = rot90(t1,ir-1);
                    % include average error:
                    if ir==1 && useMeanColor
                        errs(j,:) = sum((t1b(:)-t2(:))).^2;
                    end
                    % local error
                    errs(j,ir) = errs(j,ir)+sum( (t1b(:)-t2(:)).^2);
                end
            end
        end
        
%         % trying to vectorize, but it's slower.
%         for ir = 1:irMax
%             ptwiseErrors = rot90(ts1(:,:,:,i1s),ir-1)-repmat(t2,[1 1 1 numel(i1s)]);
%             errs(:,ir) = squeeze(sum(sum(sum(ptwiseErrors.^2,1),2),3));
%             errs(:,ir) = squeeze(sum(sum(sum((rot90(ts1(:,:,:,i1s),ir-1)-repmat(t2,[1 1 1 numel(i1s)])).^2,1),2),3));
%         end
       
        [minerr,j0] = min(errs(:));
        
        [j,ir] = ind2sub(size(errs),j0);
        i1 = i1s(j);
    else
        % first choice
    %     i1 = inds(1);
        % random choice
        i1 = i1s(randi(numel(i1s)));
        t1 = ts1Small(:,:,:,i1);
        errs = zeros(numel(i2s),4)+1e10;
        for j = 1:numel(i2s)
            i2 = i2s(j);
            t2 = ts2Small(:,:,:,i2);

            % spatial error
            for ir = 1:irMax
                t1b = rot90(t1,ir-1);
                % local error
                errs(j,ir) = sum( (t1b(:)-t2(:)).^2);
                % average error:
    %             errs(j,ir) = sum((t1b(:)-t2(:))).^2;
            end
        end
        [minerr,j0] = min(errs(:));
        [j,ir] = ind2sub(size(errs),j0);
        i2 = i2s(j);
    end
    finished(i1,1) = i2;
    finished(i2,2) = i1;
    finished(i1,3) = ir;
    finished(i1,4) = minerr;
    
    
%     t1 = ts1(:,:,:,i1);
%     [iy,ix] = ind2sub([niy nix],i2);
%     im3(iys(iy)+(0:dn-1),...
%         ixs(ix)+(0:dn-1),:) = rot90(t1,ir-1);
%     errmap(iys(iy)+(0:dn-1),...
%         ixs(ix)+(0:dn-1),:) = minerr;
%     if mod(i,10)==1
%         imshow([im3 errmap/max(errmap(:))])
%         drawnow
%     end
end
toc

%% trying to sort by grayscale. doesn't work as well.
% m1 = zeros(nt,1);
% m2 = zeros(nt,1);
% for i=1:nt
%     m1(i) = m1(i)+mean(mean(rgb2gray(ts1(:,:,:,i))))/nt;
%     m2(i) = m2(i)+mean(mean(rgb2gray(ts2(:,:,:,i))))/nt;
% end
% [~,i1] = sort(m1(:));
% [~,i2] = sort(m2(:));
% I = zeros(size(m1));
% I(i2) = i1;
% finished = [i1 I i1*0+1 i1*0];
% for i=1:nt
%     errs = zeros(3,1);
%     i1 = finished(i,1);
%     i2 = finished(i,2);
%     t1 = ts1(:,:,:,i1);
%     t2 = ts2(:,:,:,i2);
%     for ir = 1:irMax
%         t1b = rot90(t1,ir-1);
%         % local error
%         errs(ir) = sum( (t1b(:)-t2(:)).^2);
%     end 
%     [~,ir] = min(errs);
%     finished(i,3) = ir;
% end

% assemble image
%%
% recreate image
im3 = im1*0;
im30 = im1*0;
ctr = 0;
for ix=1:nix
    for iy = 1:niy
        ctr = ctr+1;
        i1 = finished(ctr,2);
        ir = finished(i1,3);
        im3(iys(iy)+(0:dn-1),...
            ixs(ix)+(0:dn-1),:) = rot90(ts1(:,:,:,i1),ir-1);
        
%         ts1(:,:,:,ctr) = 
        [iy1,ix1] = ind2sub([niy nix],i1);
        ts10 = im10(iys(iy1)+(0:dn-1),...
                           ixs(ix1)+(0:dn-1),:);
        im30(iys(iy)+(0:dn-1),...
            ixs(ix)+(0:dn-1),:) = rot90(ts10,ir-1);
    end
end
%%
% if useLAB
%     imshow([lab2rgb([im1 im2 im3]) im30])
% else
%     imshow([im1 im2 im3 im30])
% end


%% optimal solution the Hungarian Algorithm.
imOpt = im1*0;
imOpt0 = im1*0;
if findOptimal
    tic
    M0 = zeros(nt,nt,irMax);

    for i1=1:nt
        for i2 = 1:nt
            if useSameImage && i1==i2
                M0(i1,i2,:) = errMax;
            else
                t2 = ts2Small(:,:,:,i2);
                for ir=1:irMax
        %         for ir=1
                    t1 = rot90(ts1Small(:,:,:,i1),ir-1);
                    if ir==1 && useMeanColor
                        M0(i1,i2,:) = sum((t1(:)-t2(:))).^2;
                    end
                    % local error
                    M0(i1,i2,ir) = M0(i1,i2,ir)+sum( (t1(:)-t2(:)).^2);
                end
            end
        end
    end
    [M,iRotMin] = min(M0,[],3);

    [assignment,~] = munkres(M);

    
    %% construct image
    finishedOpt = zeros(nt,4);
    for i=1:numel(assignment)
        ia = assignment(i);
        i1 = i;
        i2 = ia;
        ir = iRotMin(i1,i2);
        % source
        t1 = ts1(:,:,:,i1);
        t1 = rot90(t1,ir-1);

        %target
        [iy,ix] = ind2sub([niy nix],i2);
    %     t1 = t1*0+i/nt;
        imOpt(iys(iy)+(0:dn-1),...
              ixs(ix)+(0:dn-1),:) = t1;
    %         imshow(imOpt)
    %         drawnow
    %     end
    
        [iy1,ix1] = ind2sub([niy nix],i1);
        t10 = im10(iys(iy1)+(0:dn-1),...
                           ixs(ix1)+(0:dn-1),:);
        imOpt0(iys(iy)+(0:dn-1),...
               ixs(ix)+(0:dn-1),:) = rot90(t10,ir-1);
    
        finishedOpt(i1,1) = i2;
        finishedOpt(i2,2) = i1;
        finishedOpt(i1,3) = ir;
        finishedOpt(i1,4) = M(i1,i2);
    end
    toc
    % imshow([im3 imOpt])
    %%
%     if useLAB
%         figure(1)
%         imshow(lab2rgb([im2 zeros(ny,10,3) im3 zeros(ny,10,3) imOpt]))
%         figure(2)
%         imshow([lab2rgb(im2) zeros(ny,10,3) im30 zeros(ny,10,3) imOpt0])
%     else
%         figure(1)
%         imshow([im2 zeros(ny,10,3) im3 zeros(ny,10,3) imOpt])
%         figure(2)
%         imshow([im2 zeros(ny,10,3) im30 zeros(ny,10,3) imOpt0])
%     end
%%
end


% if useLAB
%     im1 = lab2rgb(im1);
%     im2 = lab2rgb(im2);
%     imOpt = lab2rgb(imOpt);
% end
% imshow([im10 im30 imOpt0])

